import { NextResponse } from 'next/server';
import { supabaseFetch } from '../../../lib/supabaseServer';

export const dynamic = 'force-dynamic';

const BUSINESS_ID = 'biz_96_aziatok';
const TYUMEN_TZ = 'Asia/Yekaterinburg';

const RESTAURANTS = {
  all: 'Вся сеть',
  aziatok: '96 Азиаток',
  akvatoria: 'Акватория'
};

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

function getLocalDate() {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: TYUMEN_TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).formatToParts(new Date());

  const get = (type) => parts.find((part) => part.type === type)?.value;

  return `${get('year')}-${get('month')}-${get('day')}`;
}

function getRange({ period, date }) {
  const endDate = date || getLocalDate();

  if (period === 'month') {
    return {
      type: 'month',
      startDate: monthStart(endDate),
      endDate
    };
  }

  if (period === 'week') {
    return {
      type: 'week',
      startDate: weekStartMonday(endDate),
      endDate
    };
  }

  return {
    type: 'day',
    startDate: endDate,
    endDate
  };
}

function normalizePeriod(value) {
  if (['day', 'week', 'month'].includes(value)) return value;
  return 'day';
}

function normalizeRestaurantId(value) {
  if (['all', 'aziatok', 'akvatoria'].includes(value)) return value;
  return 'all';
}

function sum(rows, field) {
  return (Array.isArray(rows) ? rows : []).reduce((total, row) => {
    return total + toNumber(row?.[field]);
  }, 0);
}

function uniqueCount(rows, field) {
  return new Set(
    (Array.isArray(rows) ? rows : [])
      .map((row) => row?.[field])
      .filter(Boolean)
  ).size;
}

function buildQuery(params) {
  return Object.entries(params)
    .filter(([, value]) => value !== undefined && value !== null && value !== '')
    .map(([key, value]) => `${key}=${value}`)
    .join('&');
}

async function fetchTable(table, queryParams) {
  const query = buildQuery(queryParams);
  return supabaseFetch(`/rest/v1/${table}?${query}`).catch((error) => {
    console.error(`Loyalty fetch ${table} error:`, error);
    return [];
  });
}

function mapProgram(row) {
  return {
    id: row.id,
    businessId: row.business_id,
    organizationId: row.organization_id,
    organizationName: row.organization_name,
    programId: row.program_id,
    walletId: row.wallet_id,
    name: row.name,
    description: row.description,
    programType: row.program_type,
    isActive: Boolean(row.is_active),
    serviceFrom: row.service_from,
    serviceTo: row.service_to,
    loadedAt: row.loaded_at,
    raw: null
  };
}

function mapCustomer(row) {
  return {
    id: row.id,
    customerId: row.customer_id,
    name: row.name,
    surname: row.surname,
    phone: row.phone,
    email: row.email,
    cardNumber: row.card_number,
    cardTrack: row.card_track,
    categoryName: row.category_name || 'Без категории',
    walletId: row.wallet_id,
    walletBalance: toNumber(row.wallet_balance),
    walletBalanceText: money(row.wallet_balance),
    consentStatus: row.consent_status,
    isDeleted: Boolean(row.is_deleted),
    firstOrderDate: row.first_order_date,
    lastProcessedOrderDate: row.last_processed_order_date,
    loadedAt: row.loaded_at,
    raw: null
  };
}

function mapSale(row) {
  const revenue = toNumber(row.revenue);
  const discountSum = toNumber(row.discount_sum);
  const dishDiscountSum = toNumber(row.dish_discount_sum);
  const checks = toNumber(row.checks_count);
  const guests = toNumber(row.guests_count);
  const avgCheck = checks > 0 ? Math.round(revenue / checks) : toNumber(row.avg_check);

  const discountPercent =
    revenue > 0
      ? Number(((Math.abs(discountSum) / revenue) * 100).toFixed(2))
      : toNumber(row.discount_percent);

  return {
    id: row.id,
    business_id: row.business_id,
    business_date: row.business_date,
    restaurant_id: row.restaurant_id,
    store_name: row.store_name,
    card_type_name: row.card_type_name || 'Без типа карты',
    card_name: row.card_name || 'Без карты',
    revenue,
    discount_sum: discountSum,
    dish_discount_sum: dishDiscountSum,
    checks_count: checks,
    guests_count: guests,
    avg_check: avgCheck,
    discount_percent: discountPercent,
    raw: null,
    loaded_at: row.loaded_at
  };
}

function aggregateCards(rows) {
  const map = new Map();

  for (const row of rows) {
    const key = `${row.card_type_name}|${row.card_name}`;

    if (!map.has(key)) {
      map.set(key, {
        cardTypeName: row.card_type_name,
        cardName: row.card_name,
        revenue: 0,
        discountSum: 0,
        dishDiscountSum: 0,
        checks: 0,
        guests: 0,
        rowsCount: 0
      });
    }

    const item = map.get(key);

    item.revenue += toNumber(row.revenue);
    item.discountSum += toNumber(row.discount_sum);
    item.dishDiscountSum += toNumber(row.dish_discount_sum);
    item.checks += toNumber(row.checks_count);
    item.guests += toNumber(row.guests_count);
    item.rowsCount += 1;
  }

  return Array.from(map.values())
    .map((item) => {
      const avgCheck = item.checks > 0 ? Math.round(item.revenue / item.checks) : 0;
      const discountPercent =
        item.revenue > 0
          ? Number(((Math.abs(item.discountSum) / item.revenue) * 100).toFixed(2))
          : 0;

      return {
        ...item,
        revenueText: money(item.revenue),
        discountSumText: money(item.discountSum),
        dishDiscountSumText: money(item.dishDiscountSum),
        avgCheck,
        avgCheckText: money(avgCheck),
        discountPercent,
        discountPercentText: percent(discountPercent)
      };
    })
    .sort((a, b) => b.revenue - a.revenue);
}

function aggregateDays(rows) {
  const map = new Map();

  for (const row of rows) {
    const key = row.business_date;

    if (!map.has(key)) {
      map.set(key, {
        businessDate: row.business_date,
        label: row.business_date,
        revenue: 0,
        discountSum: 0,
        dishDiscountSum: 0,
        checks: 0,
        guests: 0,
        cardTypes: new Set(),
        cards: new Set()
      });
    }

    const item = map.get(key);

    item.revenue += toNumber(row.revenue);
    item.discountSum += toNumber(row.discount_sum);
    item.dishDiscountSum += toNumber(row.dish_discount_sum);
    item.checks += toNumber(row.checks_count);
    item.guests += toNumber(row.guests_count);
    item.cardTypes.add(row.card_type_name);
    item.cards.add(row.card_name);
  }

  return Array.from(map.values())
    .map((item) => {
      const avgCheck = item.checks > 0 ? Math.round(item.revenue / item.checks) : 0;
      const discountPercent =
        item.revenue > 0
          ? Number(((Math.abs(item.discountSum) / item.revenue) * 100).toFixed(2))
          : 0;

      return {
        businessDate: item.businessDate,
        label: item.label,
        revenue: item.revenue,
        revenueText: money(item.revenue),
        discountSum: item.discountSum,
        discountSumText: money(item.discountSum),
        dishDiscountSum: item.dishDiscountSum,
        dishDiscountSumText: money(item.dishDiscountSum),
        checks: item.checks,
        guests: item.guests,
        avgCheck,
        avgCheckText: money(avgCheck),
        discountPercent,
        discountPercentText: percent(discountPercent),
        cardTypesCount: item.cardTypes.size,
        cardsCount: item.cards.size
      };
    })
    .sort((a, b) => b.businessDate.localeCompare(a.businessDate));
}

function aggregateRestaurants(rows) {
  const map = new Map();

  for (const row of rows) {
    const key = row.restaurant_id || 'unknown';

    if (!map.has(key)) {
      map.set(key, {
        restaurantId: key,
        name: RESTAURANTS[key] || key,
        revenue: 0,
        discountSum: 0,
        dishDiscountSum: 0,
        checks: 0,
        guests: 0,
        cardTypes: new Set(),
        cards: new Set()
      });
    }

    const item = map.get(key);

    item.revenue += toNumber(row.revenue);
    item.discountSum += toNumber(row.discount_sum);
    item.dishDiscountSum += toNumber(row.dish_discount_sum);
    item.checks += toNumber(row.checks_count);
    item.guests += toNumber(row.guests_count);
    item.cardTypes.add(row.card_type_name);
    item.cards.add(row.card_name);
  }

  return Array.from(map.values())
    .map((item) => {
      const avgCheck = item.checks > 0 ? Math.round(item.revenue / item.checks) : 0;
      const discountPercent =
        item.revenue > 0
          ? Number(((Math.abs(item.discountSum) / item.revenue) * 100).toFixed(2))
          : 0;

      return {
        restaurantId: item.restaurantId,
        name: item.name,
        revenue: item.revenue,
        revenueText: money(item.revenue),
        discountSum: item.discountSum,
        discountSumText: money(item.discountSum),
        dishDiscountSum: item.dishDiscountSum,
        dishDiscountSumText: money(item.dishDiscountSum),
        checks: item.checks,
        guests: item.guests,
        avgCheck,
        avgCheckText: money(avgCheck),
        discountPercent,
        discountPercentText: percent(discountPercent),
        cardTypesCount: item.cardTypes.size,
        cardsCount: item.cards.size
      };
    })
    .sort((a, b) => b.revenue - a.revenue);
}

function aggregateCategories(customers) {
  const map = new Map();

  for (const customer of customers) {
    const key = customer.categoryName || 'Без категории';

    if (!map.has(key)) {
      map.set(key, {
        categoryName: key,
        customersCount: 0,
        totalBalance: 0
      });
    }

    const item = map.get(key);

    item.customersCount += 1;
    item.totalBalance += toNumber(customer.walletBalance);
  }

  return Array.from(map.values())
    .map((item) => ({
      ...item,
      totalBalanceText: money(item.totalBalance)
    }))
    .sort((a, b) => b.totalBalance - a.totalBalance);
}

export async function GET(request) {
  try {
    const { searchParams } = new URL(request.url);

    const selectedRestaurantId = normalizeRestaurantId(
      searchParams.get('restaurant_id') || searchParams.get('restaurantId') || 'all'
    );

    const periodType = normalizePeriod(searchParams.get('period') || 'day');
    const selectedDate = searchParams.get('date') || null;

    const { type, startDate, endDate } = getRange({
      period: periodType,
      date: selectedDate
    });

    const restaurantFilter =
      selectedRestaurantId === 'all'
        ? undefined
        : `eq.${selectedRestaurantId}`;

    const programsRaw = await fetchTable('loyalty_programs', {
      select: 'id,business_id,organization_id,organization_name,program_id,wallet_id,name,description,program_type,is_active,service_from,service_to,loaded_at',
      business_id: `eq.${BUSINESS_ID}`,
      order: 'loaded_at.desc',
      limit: '100'
    });

    const customersRaw = await fetchTable('loyalty_customers', {
      select: 'id,business_id,organization_id,organization_name,customer_id,program_id,wallet_id,name,surname,phone,email,card_number,card_track,category_name,wallet_balance,consent_status,is_deleted,first_order_date,last_processed_order_date,loaded_at',
      business_id: `eq.${BUSINESS_ID}`,
      order: 'wallet_balance.desc',
      limit: '1000'
    });

    const salesQuery = {
      select: 'id,business_id,business_date,restaurant_id,store_name,card_type_name,card_name,revenue,discount_sum,dish_discount_sum,checks_count,guests_count,avg_check,discount_percent,loaded_at',
      business_id: `eq.${BUSINESS_ID}`,
      business_date: `gte.${startDate}`,
      order: 'business_date.desc,revenue.desc',
      limit: '10000'
    };

    if (restaurantFilter) {
      salesQuery.restaurant_id = restaurantFilter;
    }

    const salesRaw = await fetchTable('loyalty_sales_daily', salesQuery);

    const programs = programsRaw.map(mapProgram);
    const customers = customersRaw.map(mapCustomer);
    const salesRows = salesRaw.map(mapSale);

    const activeProgram = programs.find((program) => program.isActive) || programs[0] || null;

    const totalsRevenue = sum(salesRows, 'revenue');
    const totalsDiscount = sum(salesRows, 'discount_sum');
    const totalsDishDiscount = sum(salesRows, 'dish_discount_sum');
    const totalsChecks = sum(salesRows, 'checks_count');
    const totalsGuests = sum(salesRows, 'guests_count');

    const avgCheck = totalsChecks > 0 ? Math.round(totalsRevenue / totalsChecks) : 0;
    const discountPercent =
      totalsRevenue > 0
        ? Number(((Math.abs(totalsDiscount) / totalsRevenue) * 100).toFixed(2))
        : 0;

    const cards = aggregateCards(salesRows);
    const days = aggregateDays(salesRows);
    const restaurants = aggregateRestaurants(salesRows);
    const categories = aggregateCategories(customers);

    const totalBonusBalance = customers.reduce((total, item) => {
      return total + toNumber(item.walletBalance);
    }, 0);

    const customerStats = {
      customersCount: customers.length,
      categoriesCount: categories.length,
      totalBonusBalance,
      totalBonusBalanceText: money(totalBonusBalance),
      topCategory: categories[0] || null
    };

    const bestCard = cards[0] || null;

    return NextResponse.json({
      ok: true,
      source: 'supabase',
      selectedRestaurantId,
      restaurant: {
        id: selectedRestaurantId,
        name: RESTAURANTS[selectedRestaurantId] || selectedRestaurantId
      },
      period: {
        type,
        startDate,
        endDate
      },
      hasLoyaltyData: Boolean(programs.length || customers.length || salesRows.length),

      programs,
      activeProgram,
      customers,
      customerStats,

      salesRows: salesRows.slice(0, 100),

      totals: {
        revenue: totalsRevenue,
        revenueText: money(totalsRevenue),
        discountSum: totalsDiscount,
        discountSumText: money(totalsDiscount),
        dishDiscountSum: totalsDishDiscount,
        dishDiscountSumText: money(totalsDishDiscount),
        checks: totalsChecks,
        guests: totalsGuests,
        avgCheck,
        avgCheckText: money(avgCheck),
        discountPercent,
        discountPercentText: percent(discountPercent)
      },

      cards,
      days,
      restaurants,
      categories,

      summary: {
        title: 'Лояльность загружена',
        text: `За период ${startDate} — ${endDate}: продажи по картам ${money(totalsRevenue)}, скидки ${money(totalsDiscount)}, средний чек ${money(avgCheck)}, скидка ${percent(discountPercent)}.`,
        bestCard: bestCard
          ? `${bestCard.cardTypeName} / ${bestCard.cardName}: ${bestCard.revenueText}`
          : 'нет данных',
        customersText: `Клиентов в базе: ${customers.length}. Общий бонусный баланс: ${money(totalBonusBalance)}.`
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
