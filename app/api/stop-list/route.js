import { NextResponse } from 'next/server';
import { supabaseFetch } from '../../../lib/supabaseServer';
import { assertApiAccess } from '../../../lib/saasAccessGuard';

const DEFAULT_RESTAURANT_ID = 'all';

function toNumber(value, fallback = 0) {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

function formatMoney(value) {
  return `${Math.round(toNumber(value)).toLocaleString('ru-RU')} ₽`;
}

function enc(value) {
  return encodeURIComponent(String(value ?? ''));
}

function dateToUTC(dateString) {
  return new Date(`${dateString}T00:00:00.000Z`);
}

function addDays(dateString, days) {
  const date = dateToUTC(dateString);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function weekStartMonday(dateString) {
  const date = dateToUTC(dateString);
  const day = date.getUTCDay();
  const diff = day === 0 ? 6 : day - 1;
  date.setUTCDate(date.getUTCDate() - diff);
  return date.toISOString().slice(0, 10);
}

function monthStart(dateString) {
  return `${dateString.slice(0, 8)}01`;
}

function getBusinessDate() {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Yekaterinburg',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).formatToParts(new Date());
  const get = (type) => parts.find((part) => part.type === type)?.value;
  return `${get('year')}-${get('month')}-${get('day')}`;
}

function getPeriodRange(date, period) {
  const selectedDate = date || getBusinessDate();
  if (period === 'week') {
    const startDate = weekStartMonday(selectedDate);
    return { startDate, endDate: addDays(startDate, 6) };
  }
  if (period === 'month') {
    return { startDate: monthStart(selectedDate), endDate: selectedDate };
  }
  return { startDate: selectedDate, endDate: selectedDate };
}

function levelForRow(row) {
  const loss = toNumber(row?.estimated_loss);
  if (loss >= 5000) return 'bad';
  if (loss > 0) return 'warn';
  return 'info';
}

function formatDuration(row) {
  const minutes = toNumber(row?.minutes_in_stop);
  if (!minutes) return row?.duration_text || '';
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours && rest) return `${hours} ч ${rest} мин в стопе`;
  if (hours) return `${hours} ч в стопе`;
  return `${minutes} мин в стопе`;
}

function normalizeName(value) {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

function stopItemName(row) {
  return row?.product_name || row?.item_name || row?.name || '';
}

function stopStartedAt(row) {
  return row?.started_at || row?.date_add || row?.loaded_at || row?.created_at || '';
}

function minutesSince(value) {
  if (!value) return 0;
  const started = new Date(value);
  if (Number.isNaN(started.getTime())) return 0;
  return Math.max(0, Math.round((Date.now() - started.getTime()) / 60000));
}

function uniqueValues(values) {
  return [...new Set(values.filter(Boolean))];
}

function historyStartForDate(dateString) {
  return addDays(dateString, -14);
}

function dateInHistoryWindow(historyDate, businessDate) {
  if (!historyDate || !businessDate) return false;
  return historyDate >= historyStartForDate(businessDate) && historyDate < businessDate;
}

function findDishHistory(stopRow, dishRows, fallbackRestaurantId) {
  const name = normalizeName(stopItemName(stopRow));
  if (!name) return [];

  const businessDate = stopRow?.business_date;
  const restaurantId = stopRow?.restaurant_id || (fallbackRestaurantId !== 'all' ? fallbackRestaurantId : '');
  const candidates = (Array.isArray(dishRows) ? dishRows : []).filter((row) => (
    (!restaurantId || row?.restaurant_id === restaurantId)
    && dateInHistoryWindow(row?.business_date, businessDate)
  ));

  const exact = candidates.filter((row) => normalizeName(row?.dish_name) === name);
  if (exact.length) return exact;
  if (name.length <= 3) return [];

  return candidates.filter((row) => {
    const dishName = normalizeName(row?.dish_name);
    return dishName.length > 3 && (dishName.includes(name) || name.includes(dishName));
  });
}

async function fetchDishHistoryForStopRows(rows, fallbackRestaurantId) {
  const activeRows = (Array.isArray(rows) ? rows : []).filter((row) => row?.status !== 'resolved' && row?.status !== 'hidden');
  const businessDates = uniqueValues(activeRows.map((row) => row?.business_date));
  if (!activeRows.length || !businessDates.length) return [];

  const minHistoryDate = businessDates.reduce((min, date) => {
    const start = historyStartForDate(date);
    return !min || start < min ? start : min;
  }, '');
  const maxBusinessDate = businessDates.reduce((max, date) => (!max || date > max ? date : max), '');

  const restaurantIds = uniqueValues(activeRows.map((row) => {
    const value = row?.restaurant_id || (fallbackRestaurantId !== 'all' ? fallbackRestaurantId : '');
    return value && value !== 'all' ? value : '';
  }));
  const restaurantFilter = restaurantIds.length
    ? `&restaurant_id=in.(${restaurantIds.map(enc).join(',')})`
    : (fallbackRestaurantId && fallbackRestaurantId !== 'all' ? `&restaurant_id=eq.${enc(fallbackRestaurantId)}` : '');

  return supabaseFetch(
    `/rest/v1/dish_sales?select=restaurant_id,business_date,dish_name,revenue,quantity&business_date=gte.${enc(minHistoryDate)}&business_date=lt.${enc(maxBusinessDate)}${restaurantFilter}&limit=20000`
  ).catch(() => []);
}

async function enrichStopRowsWithEstimatedLoss(rows, fallbackRestaurantId) {
  const dishRows = await fetchDishHistoryForStopRows(rows, fallbackRestaurantId);

  return (Array.isArray(rows) ? rows : []).map((row) => {
    if (row?.status === 'hidden') return row;

    const minutesInStop = minutesSince(stopStartedAt(row));
    const history = findDishHistory(row, dishRows, fallbackRestaurantId);
    const historyRevenue = history.reduce((sum, item) => sum + toNumber(item?.revenue), 0);
    const historyDays = new Set(history.map((item) => item?.business_date).filter(Boolean)).size;

    if (!history.length || !historyDays) {
      return {
        ...row,
        minutes_in_stop: minutesInStop,
        duration_text: formatDuration({ ...row, minutes_in_stop: minutesInStop }),
        avg_daily_revenue: 0,
        estimated_loss: 0,
        estimated_loss_text: 'на проверке',
        loss_status: 'no_history',
        level: 'info'
      };
    }

    const avgDailyRevenue = historyRevenue / historyDays;
    const estimatedLoss = Math.round((avgDailyRevenue / 1440) * minutesInStop);

    return {
      ...row,
      minutes_in_stop: minutesInStop,
      duration_text: formatDuration({ ...row, minutes_in_stop: minutesInStop }),
      avg_daily_revenue: Math.round(avgDailyRevenue * 100) / 100,
      estimated_loss: estimatedLoss,
      estimated_loss_text: formatMoney(estimatedLoss),
      loss_status: 'estimated',
      level: estimatedLoss >= 5000 ? 'bad' : estimatedLoss > 0 ? 'warn' : 'info'
    };
  });
}

function normalizeStopRows(rows) {
  const items = (Array.isArray(rows) ? rows : [])
    .map((row) => ({
      id: row.id,
      itemId: row.item_id,
      productId: row.product_id,
      businessDate: row.business_date,
      restaurantId: row.restaurant_id,
      productName: row.product_name,
      itemName: stopItemName(row) || 'Позиция без названия',
      category: row.category || row.group_name || 'Меню',
      status: row.status || 'active',
      reason: row.reason || formatDuration(row) || 'Позиция сейчас недоступна для продажи.',
      startedAt: stopStartedAt(row),
      startedAtText: stopStartedAt(row) ? String(stopStartedAt(row)).slice(11, 16) : '',
      minutesInStop: toNumber(row.minutes_in_stop),
      durationText: formatDuration(row),
      avgDailyRevenue: toNumber(row.avg_daily_revenue),
      estimatedLoss: toNumber(row.estimated_loss),
      estimatedLossText: row.estimated_loss_text || formatMoney(row.estimated_loss),
      lossStatus: row.loss_status || (toNumber(row.estimated_loss) > 0 ? 'estimated' : 'no_history'),
      level: row.level || levelForRow(row),
      source: row.source || 'stop_list_items',
      updatedAt: row.updated_at
    }))
    .filter((row) => row.status !== 'hidden')
    .sort((a, b) => b.estimatedLoss - a.estimatedLoss);

  const totalLoss = items.reduce((sum, item) => sum + toNumber(item.estimatedLoss), 0);
  const activeCount = items.filter((item) => item.status !== 'resolved').length;

  return {
    items,
    activeCount,
    totalLoss,
    totalLossText: formatMoney(totalLoss),
    criticalCount: items.filter((item) => item.level === 'bad').length,
    hasEstimatedLossData: items.some((item) => item.lossStatus === 'estimated' && item.estimatedLoss > 0)
  };
}

export async function GET(request) {
  const { searchParams } = new URL(request.url);
  const restaurantId = searchParams.get('restaurant_id') || DEFAULT_RESTAURANT_ID;
  const period = searchParams.get('period') || 'day';
  const date = searchParams.get('date') || undefined;
  const { startDate, endDate } = getPeriodRange(date, period);

  const guard = await assertApiAccess(request, { restaurantId, section: 'reports' });
  if (!guard.ok) return NextResponse.json(guard.body, { status: guard.status });

  try {
    const restaurantFilter = restaurantId && restaurantId !== 'all'
      ? `&restaurant_id=eq.${encodeURIComponent(restaurantId)}`
      : '';

    const rows = await supabaseFetch(
      `/rest/v1/stop_list_items?select=*&business_date=gte.${startDate}&business_date=lte.${endDate}${restaurantFilter}&order=estimated_loss.desc`,
      { headers: { Prefer: 'return=representation' } }
    );

    const enrichedRows = await enrichStopRowsWithEstimatedLoss(rows, restaurantId);
    const normalized = normalizeStopRows(enrichedRows);

    return NextResponse.json({
      ok: true,
      source: 'stop_list_items',
      sourceNote: 'estimated_loss рассчитан по истории dish_sales за последние 14 дней; это оценка, не кассовый факт iiko',
      selectedRestaurantId: restaurantId,
      period,
      startDate,
      endDate,
      hasStopListData: normalized.items.length > 0,
      ...normalized
    });
  } catch (error) {
    console.error('stop-list error:', error);
    return NextResponse.json({
      ok: true,
      source: 'stop_list_items',
      selectedRestaurantId: restaurantId,
      period,
      startDate,
      endDate,
      hasStopListData: false,
      items: [],
      activeCount: 0,
      totalLoss: 0,
      totalLossText: formatMoney(0),
      hasEstimatedLossData: false,
      sourceNote: 'estimated_loss рассчитан по истории dish_sales за последние 14 дней; это оценка, не кассовый факт iiko',
      warning: error?.message || 'stop_list_items unavailable'
    });
  }
}
