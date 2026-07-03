import { NextResponse } from 'next/server';
import { supabaseFetch } from '../../../lib/supabaseServer';

const BUSINESS_ID = 'biz_96_aziatok';
const TYUMEN_TZ = 'Asia/Yekaterinburg';

function toNumber(value, fallback = 0) {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

function money(value) {
  return `${Math.round(toNumber(value)).toLocaleString('ru-RU')} ₽`;
}

function percent(value) {
  return `${toNumber(value).toFixed(2)}%`;
}

function dateToUTC(dateString) {
  return new Date(`${dateString}T00:00:00.000Z`);
}

function addDays(dateString, days) {
  const date = dateToUTC(dateString);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function monthStart(dateString) {
  return `${dateString.slice(0, 8)}01`;
}

function weekStartMonday(dateString) {
  const date = dateToUTC(dateString);
  const day = date.getUTCDay();
  const diff = day === 0 ? 6 : day - 1;
  date.setUTCDate(date.getUTCDate() - diff);
  return date.toISOString().slice(0, 10);
}

function getLocalDateParts(timeZone = TYUMEN_TZ) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    hourCycle: 'h23'
  }).formatToParts(new Date());

  const get = (type) => parts.find((part) => part.type === type)?.value;

  return {
    date: `${get('year')}-${get('month')}-${get('day')}`,
    hour: Number(get('hour') || 0)
  };
}

function getDefaultOperationalDate() {
  const local = getLocalDateParts();
  return local.hour < 2 ? addDays(local.date, -1) : local.date;
}

function normalizePeriod(period) {
  return ['day', 'week', 'month'].includes(period) ? period : 'day';
}

function getRange({ date, period }) {
  const normalized = normalizePeriod(period);
  const endDate = date || getDefaultOperationalDate();

  if (normalized === 'month') {
    return {
      period: normalized,
      startDate: monthStart(endDate),
      endDate
    };
  }

  if (normalized === 'week') {
    return {
      period: normalized,
      startDate: weekStartMonday(endDate),
      endDate
    };
  }

  return {
    period: normalized,
    startDate: endDate,
    endDate
  };
}

function restaurantName(id) {
  if (id === 'akvatoria') return 'Акватория';
  if (id === 'aziatok') return '96 Азиаток';
  if (id === 'all') return 'Вся сеть';
  return id || 'Ресторан';
}

function safeArray(value) {
  return Array.isArray(value) ? value : [];
}

function groupBy(list, keyFn) {
  return safeArray(list).reduce((map, item) => {
    const key = keyFn(item);
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(item);
    return map;
  }, new Map());
}

function sum(list, field) {
  return safeArray(list).reduce((total, item) => total + toNumber(item?.[field]), 0);
}

function uniqueCount(list, field) {
  return new Set(
    safeArray(list)
      .map((item) => item?.[field])
      .filter(Boolean)
  ).size;
}

function sortByRevenueDesc(a, b) {
  return toNumber(b.revenue) - toNumber(a.revenue);
}

function buildTotals(rows) {
  const revenue = sum(rows, 'revenue');
  const discountSum = sum(rows, 'discount_sum');
  const dishDiscountSum = sum(rows, 'dish_discount_sum');
  const checks = sum(rows, 'checks_count');
  const guests = sum(rows, 'guests_count');

  const avgCheck = checks > 0 ? Math.round(revenue / checks) : 0;
  const discountPercent = revenue > 0 ? Number(((Math.abs(discountSum) / revenue) * 100).toFixed(2)) : 0;

  return {
    revenue,
    revenueText: money(revenue),

    discountSum,
    discountSumText: money(discountSum),

    dishDiscountSum,
    dishDiscountSumText: money(dishDiscountSum),

    checks,
    guests,
    avgCheck,
    avgCheckText: money(avgCheck),

    discountPercent,
    discountPercentText: percent(discountPercent)
  };
}

function buildCardRows(rows) {
  const grouped = groupBy(rows, (row) => `${row.card_type_name || 'Без типа карты'}|||${row.card_name || 'Без карты'}`);

  return Array.from(grouped.entries())
    .map(([key, list]) => {
      const [cardTypeName, cardName] = key.split('|||');
      const totals = buildTotals(list);

      return {
        cardTypeName,
        cardName,
        ...totals,
        rowsCount: list.length
      };
    })
    .sort(sortByRevenueDesc);
}

function buildDayRows(rows) {
  const grouped = groupBy(rows, (row) => row.business_date || 'unknown');

  return Array.from(grouped.entries())
    .map(([businessDate, list]) => ({
      businessDate,
      label: businessDate,
      ...buildTotals(list),
      cardTypesCount: uniqueCount(list, 'card_type_name'),
      cardsCount: uniqueCount(list, 'card_name')
    }))
    .sort((a, b) => String(b.businessDate).localeCompare(String(a.businessDate)));
}

function buildRestaurantRows(rows) {
  const grouped = groupBy(rows, (row) => row.restaurant_id || 'unknown');

  return Array.from(grouped.entries())
    .map(([restaurantId, list]) => ({
      restaurantId,
      name: restaurantName(restaurantId),
      ...buildTotals(list),
      cardTypesCount: uniqueCount(list, 'card_type_name'),
      cardsCount: uniqueCount(list, 'card_name')
    }))
    .sort(sortByRevenueDesc);
}

function buildCategoryRows(customers) {
  const grouped = groupBy(customers, (row) => row.category_name || 'Без категории');

  return Array.from(grouped.entries())
    .map(([categoryName, list]) => {
      const totalBalance = sum(list, 'wallet_balance');

      return {
        categoryName,
        customersCount: list.length,
        totalBalance,
        totalBalanceText: money(totalBalance)
      };
    })
    .sort((a, b) => b.customersCount - a.customersCount);
}

function buildCustomers(customers) {
  return safeArray(customers)
    .map((row) => ({
      id: row.id,
      customerId: row.customer_id,
      name: row.name || 'Гость',
      phone: row.phone || '',
      email: row.email || '',
      cardNumber: row.card_number || '',
      cardTrack: row.card_track || '',
      categoryName: row.category_name || 'Без категории',
      walletId: row.wallet_id || '',
      walletBalance: toNumber(row.wallet_balance),
      walletBalanceText: money(row.wallet_balance),
      loadedAt: row.loaded_at,
      raw: row.raw || null
    }))
    .sort((a, b) => b.walletBalance - a.walletBalance)
    .slice(0, 50);
}

function buildPrograms(programs) {
  return safeArray(programs).map((row) => ({
    id: row.id,
    businessId: row.business_id,
    organizationId: row.organization_id,
    organizationName: row.organization_name,
    programId: row.program_id,
    walletId: row.wallet_id,
    name: row.name,
    description: row.description,
    programType: row.program_type,
    isActive: row.is_active,
    serviceFrom: row.service_from,
    serviceTo: row.service_to,
    loadedAt: row.loaded_at,
    raw: row.raw || null
  }));
}

async function fetchLoyaltyPrograms() {
  const query = [
    '/rest/v1/loyalty_programs?select=*',
    `business_id=eq.${BUSINESS_ID}`,
    'order=loaded_at.desc',
    'limit=20'
  ].join('&');

  const rows = await supabaseFetch(query).catch(() => []);
  return safeArray(rows);
}

async function fetchLoyaltyCustomers() {
  const query = [
    '/rest/v1/loyalty_customers?select=*',
    `business_id=eq.${BUSINESS_ID}`,
    'order=loaded_at.desc',
    'limit=500'
  ].join('&');

  const rows = await supabaseFetch(query).catch(() => []);
  return safeArray(rows);
}

async function fetchLoyaltySales({ restaurantId, startDate, endDate }) {
  const filters = [
    '/rest/v1/loyalty_sales_daily?select=*',
    `business_id=eq.${BUSINESS_ID}`,
    `business_date=gte.${startDate}`,
    `business_date=lte.${endDate}`,
    restaurantId && restaurantId !== 'all' ? `restaurant_id=eq.${restaurantId}` : '',
    'order=business_date.desc',
    'limit=10000'
  ].filter(Boolean);

  const rows = await supabaseFetch(filters.join('&')).catch(() => []);
  return safeArray(rows);
}

function buildEmptyResponse({ restaurantId, period, startDate, endDate }) {
  return {
    ok: true,
    source: 'supabase',
    selectedRestaurantId: restaurantId,
    restaurant: {
      id: restaurantId,
      name: restaurantName(restaurantId)
    },
    period: {
      type: period,
      startDate,
      endDate
    },
    hasLoyaltyData: false,
    programs: [],
    customers: [],
    salesRows: [],
    totals: buildTotals([]),
    cards: [],
    days: [],
    restaurants: [],
    categories: [],
    summary: {
      title: 'Данных по лояльности пока нет',
      text: 'Программа и клиенты появятся после загрузки из iikoCloud, продажи по картам появятся после n8n-ветки loyalty sales.'
    }
  };
}

export async function GET(request) {
  try {
    const { searchParams } = new URL(request.url);

    const restaurantId = searchParams.get('restaurant_id') || 'all';
    const date = searchParams.get('date') || undefined;
    const periodParam = searchParams.get('period') || 'day';

    const { period, startDate, endDate } = getRange({
      date,
      period: periodParam
    });

    const [programRows, customerRows, salesRows] = await Promise.all([
      fetchLoyaltyPrograms(),
      fetchLoyaltyCustomers(),
      fetchLoyaltySales({ restaurantId, startDate, endDate })
    ]);

    const programs = buildPrograms(programRows);
    const customers = buildCustomers(customerRows);
    const totals = buildTotals(salesRows);
    const cards = buildCardRows(salesRows);
    const days = buildDayRows(salesRows);
    const restaurants = buildRestaurantRows(salesRows);
    const categories = buildCategoryRows(customerRows);

    const hasLoyaltyData =
      programs.length > 0 ||
      customers.length > 0 ||
      salesRows.length > 0;

    if (!hasLoyaltyData) {
      return NextResponse.json(
        buildEmptyResponse({
          restaurantId,
          period,
          startDate,
          endDate
        })
      );
    }

    const bestCard = cards[0] || null;
    const topCategory = categories[0] || null;

    return NextResponse.json({
      ok: true,
      source: 'supabase',
      selectedRestaurantId: restaurantId,
      restaurant: {
        id: restaurantId,
        name: restaurantName(restaurantId)
      },
      period: {
        type: period,
        startDate,
        endDate
      },

      hasLoyaltyData: true,

      programs,
      activeProgram: programs.find((program) => program.isActive) || programs[0] || null,

      customers,
      customerStats: {
        customersCount: customers.length,
        categoriesCount: categories.length,
        totalBonusBalance: customers.reduce((total, item) => total + toNumber(item.walletBalance), 0),
        totalBonusBalanceText: money(customers.reduce((total, item) => total + toNumber(item.walletBalance), 0)),
        topCategory
      },

      salesRows,
      totals,

      cards,
      days,
      restaurants,
      categories,

      summary: {
        title: 'Лояльность загружена',
        text: `За период ${startDate} — ${endDate}: продажи по картам ${totals.revenueText}, скидки ${totals.discountSumText}, средний чек ${totals.avgCheckText}, скидка ${totals.discountPercentText}.`,
        bestCard: bestCard
          ? `${bestCard.cardTypeName} / ${bestCard.cardName}: ${bestCard.revenueText}`
          : 'нет данных',
        customersText: `Клиентов в базе: ${customers.length}. Общий бонусный баланс: ${money(customers.reduce((total, item) => total + toNumber(item.walletBalance), 0))}.`
      }
    });
  } catch (error) {
    console.error('Loyalty API error:', error);

    return NextResponse.json(
      {
        ok: false,
        error: 'loyalty_api_error',
        message: error?.message || 'Ошибка API лояльности'
      },
      { status: 500 }
    );
  }
}
