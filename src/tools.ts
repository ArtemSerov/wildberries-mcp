/**
 * MCP tools for the Wildberries Seller API.
 *
 * Tools are declared as JSON Schema (converted to Zod at registration, see
 * schema.ts) and dispatched by `handleTool`. Every API call is routed to the
 * correct per-category host via `HOSTS` (see client.ts) — Wildberries splits
 * its API across content-api / marketplace-api / statistics-api / etc.
 *
 * Endpoints aligned with OpenAPI dumps in docs/ (2026).
 */
import { HOSTS, LIMITER_KEYS, type WBClient } from "./client.js";

/** Realization report detail (Finance category). Replaces statistics v5 reportDetailByPeriod. */
const SALES_REPORTS_DETAILED = "/api/finance/v1/sales-reports/detailed";

/** YYYY-MM-DD from RFC3339 / date string. */
function toDateOnly(value: string): string {
  return value.slice(0, 10);
}

/** Past period of the same length ending the day before selected start. */
function defaultPastPeriod(dateFrom: string, dateTo: string): { start: string; end: string } {
  const start = new Date(`${toDateOnly(dateFrom)}T00:00:00Z`);
  const end = new Date(`${toDateOnly(dateTo)}T00:00:00Z`);
  const days = Math.max(0, Math.round((end.getTime() - start.getTime()) / 86_400_000));
  const pastEnd = new Date(start);
  pastEnd.setUTCDate(pastEnd.getUTCDate() - 1);
  const pastStart = new Date(pastEnd);
  pastStart.setUTCDate(pastStart.getUTCDate() - days);
  return {
    start: pastStart.toISOString().slice(0, 10),
    end: pastEnd.toISOString().slice(0, 10),
  };
}

function asNumber(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const n = Number(value);
    return Number.isFinite(n) ? n : 0;
  }
  return 0;
}

// ---------- Tool definitions ----------

export const toolDefinitions = {
  // ----- Products & content -----
  list_products: {
    description: "List seller products (cards) with pagination and optional text search",
    inputSchema: {
      type: "object" as const,
      properties: {
        limit: { type: "integer", minimum: 1, maximum: 100, description: "Number of cards to return (max 100)" },
        cursorUpdatedAt: {
          type: "string",
          description: "Pagination cursor updatedAt from previous response cursor",
        },
        cursorNmID: {
          type: "integer",
          description: "Pagination cursor nmID from previous response cursor (required together with cursorUpdatedAt)",
        },
        textSearch: { type: "string", description: "Search by seller article, WB nmID, or barcode" },
      },
    },
  },
  get_product: {
    description:
      "Get product cards by WB nm IDs via cards/list textSearch (cards/detail removed from WB API)",
    inputSchema: {
      type: "object" as const,
      properties: {
        nmIDs: {
          type: "array",
          items: { type: "integer" },
          minItems: 1,
          maxItems: 100,
          description: "Array of nomenclature IDs (max 100)",
        },
      },
      required: ["nmIDs"],
    },
  },
  update_prices: {
    description: "Update product prices (creates an async upload task)",
    inputSchema: {
      type: "object" as const,
      properties: {
        prices: {
          type: "array",
          minItems: 1,
          items: {
            type: "object",
            properties: {
              nmID: { type: "integer", description: "Nomenclature ID" },
              price: { type: "integer", minimum: 0, description: "New price in rubles" },
            },
            required: ["nmID", "price"],
          },
          description: "Array of price updates",
        },
      },
      required: ["prices"],
    },
  },
  update_stocks: {
    description: "Update FBS product stocks at a seller warehouse (by chrtId size IDs)",
    inputSchema: {
      type: "object" as const,
      properties: {
        warehouseId: { type: "integer", description: "Seller warehouse ID (use get_warehouses)" },
        stocks: {
          type: "array",
          minItems: 1,
          maxItems: 1000,
          items: {
            type: "object",
            properties: {
              chrtId: { type: "integer", description: "Product size ID (chrtId from product card)" },
              amount: { type: "integer", minimum: 0, description: "Stock quantity" },
            },
            required: ["chrtId", "amount"],
          },
          description: "Array of stock updates by chrtId",
        },
      },
      required: ["warehouseId", "stocks"],
    },
  },
  get_stocks: {
    description: "Get FBS stock levels for a seller warehouse by chrtIds (required by WB API)",
    inputSchema: {
      type: "object" as const,
      properties: {
        warehouseId: { type: "integer", description: "Seller warehouse ID (use get_warehouses)" },
        chrtIds: {
          type: "array",
          items: { type: "integer" },
          minItems: 1,
          maxItems: 1000,
          description: "Product size IDs to check (max 1000)",
        },
      },
      required: ["warehouseId", "chrtIds"],
    },
  },

  // ----- Orders & sales -----
  get_orders: {
    description: "Get FBS orders list with filters",
    inputSchema: {
      type: "object" as const,
      properties: {
        limit: { type: "integer", minimum: 1, maximum: 1000, description: "Number of orders (max 1000)" },
        next: { type: "integer", description: "Pagination cursor" },
        dateFrom: { type: "string", description: "Date from (RFC3339, e.g. 2024-01-01T00:00:00Z)" },
        dateTo: { type: "string", description: "Date to (RFC3339)" },
      },
    },
  },
  get_new_orders: {
    description: "Get new (unprocessed) FBS orders",
    inputSchema: { type: "object" as const, properties: {} },
  },
  get_sales: {
    description: "Get sales report (statistics, preliminary, ~90 days)",
    inputSchema: {
      type: "object" as const,
      properties: {
        dateFrom: { type: "string", description: "Date from (RFC3339)" },
        dateTo: { type: "string", description: "Date to (RFC3339)" },
        flag: { type: "integer", minimum: 0, maximum: 1, description: "0 = all, 1 = only new since last request" },
      },
      required: ["dateFrom"],
    },
  },
  get_incomes: {
    description: "Get FBW supplies list (supplies-api; replaces removed statistics /supplier/incomes)",
    inputSchema: {
      type: "object" as const,
      properties: {
        dateFrom: { type: "string", description: "Filter from date (YYYY-MM-DD or RFC3339)" },
        dateTo: { type: "string", description: "Filter to date (YYYY-MM-DD or RFC3339, default today)" },
        limit: { type: "integer", minimum: 1, maximum: 1000, description: "Max supplies in response (default 1000)" },
        offset: { type: "integer", minimum: 0, description: "Offset (default 0)" },
      },
      required: ["dateFrom"],
    },
  },
  get_fbw_stocks: {
    description: "Get current FBW stock levels at WB warehouses (analytics stocks-report)",
    inputSchema: {
      type: "object" as const,
      properties: {
        nmIds: {
          type: "array",
          items: { type: "integer" },
          maxItems: 1000,
          description: "Optional filter by WB nmIds (empty = all, subject to limit)",
        },
        chrtIds: {
          type: "array",
          items: { type: "integer" },
          description: "Optional size IDs (only with nmIds)",
        },
        limit: { type: "integer", minimum: 1, maximum: 250000, description: "Rows in response (default 250000)" },
        offset: { type: "integer", minimum: 0, description: "Offset (default 0)" },
      },
    },
  },

  // ----- Warehouses & supplies (FBS) -----
  get_warehouses: {
    description: "Get seller warehouses (warehouseId for stocks). For WB office list use offices separately in WB docs.",
    inputSchema: { type: "object" as const, properties: {} },
  },
  get_supply: {
    description: "Get FBS supplies (deliveries) list with pagination",
    inputSchema: {
      type: "object" as const,
      properties: {
        limit: { type: "integer", minimum: 1, maximum: 1000, description: "Number of supplies" },
        next: { type: "integer", description: "Pagination cursor" },
      },
    },
  },
  create_supply: {
    description: "Create a new FBS supply (delivery)",
    inputSchema: {
      type: "object" as const,
      properties: { name: { type: "string", description: "Supply name" } },
      required: ["name"],
    },
  },
  add_orders_to_supply: {
    description: "Attach up to 100 assembly orders to an FBS supply in one request",
    inputSchema: {
      type: "object" as const,
      properties: {
        supplyId: { type: "string", description: "Supply ID (e.g. WB-GI-1234567)" },
        orderIds: {
          type: "array",
          items: { type: "integer" },
          minItems: 1,
          maxItems: 100,
          description: "Assembly order IDs to attach (max 100)",
        },
      },
      required: ["supplyId", "orderIds"],
    },
  },
  deliver_supply: {
    description: "Close an FBS supply and send it to delivery (orders move to 'in delivery')",
    inputSchema: {
      type: "object" as const,
      properties: { supplyId: { type: "string", description: "Supply ID" } },
      required: ["supplyId"],
    },
  },
  get_supply_barcode: {
    description: "Get the QR barcode for an FBS supply (available after deliver_supply)",
    inputSchema: {
      type: "object" as const,
      properties: {
        supplyId: { type: "string", description: "Supply ID" },
        type: { type: "string", enum: ["svg", "zpl", "png"], description: "Barcode format (default svg)" },
      },
      required: ["supplyId"],
    },
  },

  // ----- Analytics & statistics -----
  get_statistics: {
    description: "Get realization report details for a period (finance-api sales-reports/detailed)",
    inputSchema: {
      type: "object" as const,
      properties: {
        dateFrom: { type: "string", description: "Start date (RFC3339 or YYYY-MM-DD)" },
        dateTo: { type: "string", description: "End date (RFC3339 or YYYY-MM-DD)" },
        limit: { type: "integer", minimum: 1, maximum: 100000, description: "Number of records (default 100000)" },
        rrdId: { type: "integer", description: "Pagination cursor (last rrdId from previous response, start with 0)" },
        period: {
          type: "string",
          enum: ["daily", "weekly"],
          description: "Report periodicity (default weekly)",
        },
      },
      required: ["dateFrom", "dateTo"],
    },
  },
  get_abc_analysis: {
    description:
      "Compute ABC analysis of products by sales revenue (Pareto) from finance realization details. A = top 80%, B = next 15%, C = bottom 5%.",
    inputSchema: {
      type: "object" as const,
      properties: {
        dateFrom: { type: "string", description: "Start date (RFC3339, e.g. 2025-01-01T00:00:00Z)" },
        dateTo: { type: "string", description: "End date (RFC3339)" },
        period: {
          type: "string",
          enum: ["daily", "weekly"],
          description: "Report periodicity (default weekly)",
        },
      },
      required: ["dateFrom", "dateTo"],
    },
  },
  get_funnel: {
    description: "Product sales funnel for a period (analytics v3 sales-funnel/products)",
    inputSchema: {
      type: "object" as const,
      properties: {
        dateFrom: { type: "string", description: "Start date (YYYY-MM-DD)" },
        dateTo: { type: "string", description: "End date (YYYY-MM-DD)" },
        pastDateFrom: { type: "string", description: "Comparison period start (optional; auto if omitted)" },
        pastDateTo: { type: "string", description: "Comparison period end (optional; auto if omitted)" },
        limit: { type: "integer", minimum: 1, maximum: 1000, description: "Cards per page (default 50)" },
        offset: { type: "integer", minimum: 0, description: "Offset (default 0)" },
        nmIds: { type: "array", items: { type: "integer" }, description: "Filter by nomenclature IDs" },
      },
      required: ["dateFrom", "dateTo"],
    },
  },
  get_paid_storage: {
    description: "Get the paid storage cost report for a period (async report: created, polled, then downloaded)",
    inputSchema: {
      type: "object" as const,
      properties: {
        dateFrom: { type: "string", description: "Start date (RFC3339)" },
        dateTo: { type: "string", description: "End date (RFC3339)" },
      },
      required: ["dateFrom", "dateTo"],
    },
  },

  // ----- Pricing reference -----
  get_commission: {
    description: "Get WB commission rates per category (subject)",
    inputSchema: {
      type: "object" as const,
      properties: {
        locale: { type: "string", enum: ["ru", "en", "zh"], description: "Locale for category names (default ru)" },
      },
    },
  },
  get_tariffs: {
    description: "Get WB box (logistics & storage) tariffs for a date",
    inputSchema: {
      type: "object" as const,
      properties: {
        date: { type: "string", description: "Date (YYYY-MM-DD, default today)" },
      },
    },
  },

  // ----- Feedbacks & questions -----
  get_feedbacks: {
    description: "Get product feedbacks (reviews)",
    inputSchema: {
      type: "object" as const,
      properties: {
        isAnswered: { type: "boolean", description: "Filter by answered status" },
        take: { type: "integer", minimum: 1, maximum: 5000, description: "Number of feedbacks to return" },
        skip: { type: "integer", minimum: 0, description: "Number of feedbacks to skip" },
        order: { type: "string", enum: ["dateAsc", "dateDesc"], description: "Sort order" },
      },
    },
  },
  reply_feedback: {
    description: "Post a reply to a customer review on Wildberries",
    inputSchema: {
      type: "object" as const,
      properties: {
        id: { type: "string", description: "Feedback ID" },
        text: { type: "string", description: "Reply text" },
      },
      required: ["id", "text"],
    },
  },
  get_questions: {
    description: "Get customer questions about products",
    inputSchema: {
      type: "object" as const,
      properties: {
        isAnswered: { type: "boolean", description: "Filter by answered status (default false)" },
        take: { type: "integer", minimum: 1, maximum: 10000, description: "Number to return (default 100)" },
        skip: { type: "integer", minimum: 0, description: "Number to skip (default 0)" },
        order: { type: "string", enum: ["dateAsc", "dateDesc"], description: "Sort order" },
      },
    },
  },
  reply_question: {
    description: "Post an answer to a customer question on Wildberries",
    inputSchema: {
      type: "object" as const,
      properties: {
        id: { type: "string", description: "Question ID" },
        text: { type: "string", description: "Answer text" },
        state: {
          type: "string",
          enum: ["wbRu", "none"],
          description: "wbRu = publish, none = reject (default wbRu)",
        },
      },
      required: ["id", "text"],
    },
  },

  // ----- Returns -----
  get_returns: {
    description: "Get buyer return claims (requests to return goods)",
    inputSchema: {
      type: "object" as const,
      properties: {
        isArchive: { type: "boolean", description: "Get archived claims instead of active (default false)" },
        limit: { type: "integer", minimum: 1, maximum: 200, description: "Number of claims (max 200)" },
        offset: { type: "integer", minimum: 0, description: "Offset for pagination" },
        nmId: { type: "integer", description: "Filter by nomenclature ID" },
      },
    },
  },

  // ----- Advertising -----
  get_balance: {
    description: "Get advertising account balance (balance, net account, bonuses)",
    inputSchema: { type: "object" as const, properties: {} },
  },
  list_campaigns: {
    description: "List advertising campaigns grouped by type and status (counts + IDs)",
    inputSchema: { type: "object" as const, properties: {} },
  },
  get_campaign_stats: {
    description: "Get full advertising statistics for campaigns over a date range (adv v3 fullstats)",
    inputSchema: {
      type: "object" as const,
      properties: {
        campaignIds: {
          type: "array",
          items: { type: "integer" },
          minItems: 1,
          maxItems: 50,
          description: "Advertising campaign IDs (max 50)",
        },
        dateFrom: { type: "string", description: "Start date (YYYY-MM-DD)" },
        dateTo: { type: "string", description: "End date (YYYY-MM-DD)" },
      },
      required: ["campaignIds", "dateFrom", "dateTo"],
    },
  },
} as const;

// ---------- Tool handlers ----------

export type ToolName = keyof typeof toolDefinitions;

export async function handleTool(
  client: WBClient,
  name: ToolName,
  args: Record<string, unknown>,
): Promise<unknown> {
  switch (name) {
    // ----- Products & content -----
    case "list_products": {
      const limit = (args.limit as number) ?? 100;
      const cursor: Record<string, unknown> = { limit };
      if (args.cursorUpdatedAt) {
        cursor.updatedAt = args.cursorUpdatedAt;
        if (args.cursorNmID !== undefined) cursor.nmID = args.cursorNmID;
      }
      const body: Record<string, unknown> = {
        settings: {
          cursor,
          filter: args.textSearch
            ? { withPhoto: -1, textSearch: args.textSearch }
            : { withPhoto: -1 },
        },
      };
      return client.post(HOSTS.content, "/content/v2/get/cards/list", body);
    }

    case "get_product": {
      // cards/detail removed — resolve each nmID via cards/list textSearch.
      const nmIDs = args.nmIDs as number[];
      const cards: unknown[] = [];
      for (const nmID of nmIDs) {
        const res = await client.post<{ cards?: unknown[] }>(HOSTS.content, "/content/v2/get/cards/list", {
          settings: {
            cursor: { limit: 100 },
            filter: { withPhoto: -1, textSearch: String(nmID) },
          },
        });
        const found = Array.isArray(res?.cards) ? res.cards : [];
        const exact = found.filter((card) => {
          const c = card as { nmID?: number; nmId?: number };
          return c.nmID === nmID || c.nmId === nmID;
        });
        cards.push(...(exact.length > 0 ? exact : found));
      }
      return { cards };
    }

    case "update_prices":
      return client.post(HOSTS.prices, "/api/v2/upload/task", { data: args.prices });

    case "update_stocks": {
      const warehouseId = args.warehouseId as number;
      return client.put(HOSTS.marketplace, `/api/v3/stocks/${warehouseId}`, { stocks: args.stocks });
    }

    case "get_stocks": {
      const warehouseId = args.warehouseId as number;
      return client.post(HOSTS.marketplace, `/api/v3/stocks/${warehouseId}`, {
        chrtIds: args.chrtIds as number[],
      });
    }

    // ----- Orders & sales -----
    case "get_orders": {
      const params: Record<string, string> = {};
      if (args.limit) params.limit = String(args.limit);
      if (args.next) params.next = String(args.next);
      if (args.dateFrom) params.dateFrom = String(args.dateFrom);
      if (args.dateTo) params.dateTo = String(args.dateTo);
      return client.get(HOSTS.marketplace, "/api/v3/orders", params);
    }

    case "get_new_orders":
      return client.get(HOSTS.marketplace, "/api/v3/orders/new");

    case "get_sales": {
      const params: Record<string, string> = { dateFrom: args.dateFrom as string };
      if (args.dateTo) params.dateTo = String(args.dateTo);
      if (args.flag !== undefined) params.flag = String(args.flag);
      return client.get(HOSTS.statistics, "/api/v1/supplier/sales", params);
    }

    case "get_incomes": {
      const dateFrom = toDateOnly(args.dateFrom as string);
      const dateTo = args.dateTo
        ? toDateOnly(args.dateTo as string)
        : new Date().toISOString().slice(0, 10);
      const query: Record<string, string> = {};
      if (args.limit !== undefined) query.limit = String(args.limit);
      if (args.offset !== undefined) query.offset = String(args.offset);
      return client.post(
        HOSTS.supplies,
        "/api/v1/supplies",
        {
          dates: [{ from: dateFrom, till: dateTo, type: "factDate" }],
        },
        Object.keys(query).length ? query : undefined,
      );
    }

    case "get_fbw_stocks": {
      const body: Record<string, unknown> = {
        limit: (args.limit as number) ?? 250000,
        offset: (args.offset as number) ?? 0,
      };
      if (args.nmIds) body.nmIds = args.nmIds;
      if (args.chrtIds) body.chrtIds = args.chrtIds;
      return client.post(HOSTS.analytics, "/api/analytics/v1/stocks-report/wb-warehouses", body);
    }

    // ----- Warehouses & supplies (FBS) -----
    case "get_warehouses":
      return client.get(HOSTS.marketplace, "/api/v3/warehouses");

    case "get_supply": {
      const params: Record<string, string> = {};
      if (args.limit) params.limit = String(args.limit);
      if (args.next) params.next = String(args.next);
      return client.get(HOSTS.marketplace, "/api/v3/supplies", params);
    }

    case "create_supply":
      return client.post(HOSTS.marketplace, "/api/v3/supplies", { name: args.name });

    case "add_orders_to_supply": {
      const supplyId = encodeURIComponent(args.supplyId as string);
      const orderIds = args.orderIds as number[];
      await client.patch(HOSTS.marketplace, `/api/marketplace/v3/supplies/${supplyId}/orders`, {
        orders: orderIds,
      });
      return { supplyId: args.supplyId, added: orderIds };
    }

    case "deliver_supply": {
      const supplyId = encodeURIComponent(args.supplyId as string);
      await client.patch(HOSTS.marketplace, `/api/v3/supplies/${supplyId}/deliver`);
      return { supplyId: args.supplyId, delivered: true };
    }

    case "get_supply_barcode": {
      const supplyId = encodeURIComponent(args.supplyId as string);
      const type = (args.type as string) ?? "svg";
      return client.get(HOSTS.marketplace, `/api/v3/supplies/${supplyId}/barcode`, { type });
    }

    // ----- Analytics & statistics -----
    case "get_statistics": {
      const body: Record<string, unknown> = {
        dateFrom: args.dateFrom,
        dateTo: args.dateTo,
        rrdId: (args.rrdId as number) ?? 0,
        period: (args.period as string) ?? "weekly",
      };
      if (args.limit !== undefined) body.limit = args.limit;
      return client.post(HOSTS.finance, SALES_REPORTS_DETAILED, body);
    }

    case "get_abc_analysis": {
      const body: Record<string, unknown> = {
        dateFrom: args.dateFrom,
        dateTo: args.dateTo,
        limit: 100000,
        rrdId: 0,
        period: (args.period as string) ?? "weekly",
      };
      type Row = {
        nmId?: number;
        nm_id?: number;
        vendorCode?: string;
        sa_name?: string;
        retailAmount?: string | number;
        retail_amount?: number;
        quantity?: number;
      };
      const raw = await client.post<Row[] | { data?: Row[] }>(HOSTS.finance, SALES_REPORTS_DETAILED, body);
      const rows: Row[] = Array.isArray(raw) ? raw : raw?.data ?? [];

      const grouped = new Map<number, { name: string; revenue: number; orders: number }>();
      for (const row of rows) {
        const nmId = row.nmId ?? row.nm_id;
        if (nmId === undefined) continue;
        const revenue = asNumber(row.retailAmount ?? row.retail_amount);
        const qty = asNumber(row.quantity);
        const name = row.vendorCode ?? row.sa_name ?? String(nmId);
        const existing = grouped.get(nmId);
        if (existing) {
          existing.revenue += revenue;
          existing.orders += qty;
        } else {
          grouped.set(nmId, { name, revenue, orders: qty });
        }
      }

      const items = Array.from(grouped.entries())
        .map(([nmId, v]) => ({ nmId, ...v }))
        .sort((a, b) => b.revenue - a.revenue);

      const totalRevenue = items.reduce((s, i) => s + i.revenue, 0);

      let cumulative = 0;
      const result = items.map((item) => {
        cumulative += item.revenue;
        const cumulativeShare = totalRevenue > 0 ? cumulative / totalRevenue : 0;
        const abcClass = cumulativeShare <= 0.8 ? "A" : cumulativeShare <= 0.95 ? "B" : "C";
        return {
          nmId: item.nmId,
          name: item.name,
          revenue: Math.round(item.revenue),
          orders: item.orders,
          revenueShare: totalRevenue > 0 ? Math.round((item.revenue / totalRevenue) * 10000) / 100 : 0,
          class: abcClass,
        };
      });

      return {
        summary: {
          A: result.filter((i) => i.class === "A").length,
          B: result.filter((i) => i.class === "B").length,
          C: result.filter((i) => i.class === "C").length,
          totalProducts: result.length,
          totalRevenue: Math.round(totalRevenue),
        },
        items: result,
      };
    }

    case "get_funnel": {
      const dateFrom = toDateOnly(args.dateFrom as string);
      const dateTo = toDateOnly(args.dateTo as string);
      const past =
        args.pastDateFrom && args.pastDateTo
          ? { start: toDateOnly(args.pastDateFrom as string), end: toDateOnly(args.pastDateTo as string) }
          : defaultPastPeriod(dateFrom, dateTo);
      const body: Record<string, unknown> = {
        selectedPeriod: { start: dateFrom, end: dateTo },
        pastPeriod: past,
        limit: (args.limit as number) ?? 50,
        offset: (args.offset as number) ?? 0,
        nmIds: (args.nmIds as number[] | undefined) ?? [],
      };
      return client.post(HOSTS.analytics, "/api/analytics/v3/sales-funnel/products", body);
    }

    case "get_paid_storage": {
      const create = await client.get<{ data?: { taskId?: string } }>(
        HOSTS.analytics,
        "/api/v1/paid_storage",
        { dateFrom: args.dateFrom as string, dateTo: args.dateTo as string },
        { limiterKey: LIMITER_KEYS.paidStorageCreate },
      );
      const taskId = create?.data?.taskId;
      if (!taskId) throw new Error("paid_storage: API did not return a taskId");
      const taskSeg = encodeURIComponent(taskId);

      await client.pollUntil({
        fn: () =>
          client.get<{ data?: { status?: string } }>(
            HOSTS.analytics,
            `/api/v1/paid_storage/tasks/${taskSeg}/status`,
            undefined,
            { limiterKey: LIMITER_KEYS.paidStorageStatus },
          ),
        done: (r) => r?.data?.status === "done",
        intervalMs: 5000,
        timeoutMs: 120_000,
        label: `paid_storage ${taskId}`,
      });

      const report = await client.get(
        HOSTS.analytics,
        `/api/v1/paid_storage/tasks/${taskSeg}/download`,
        undefined,
        { limiterKey: LIMITER_KEYS.paidStorageDownload },
      );
      return { taskId, report };
    }

    // ----- Pricing reference -----
    case "get_commission": {
      const params: Record<string, string> = {};
      if (args.locale) params.locale = String(args.locale);
      return client.get(HOSTS.common, "/api/v1/tariffs/commission", params);
    }

    case "get_tariffs": {
      const date = (args.date as string) ?? new Date().toISOString().slice(0, 10);
      return client.get(HOSTS.common, "/api/v1/tariffs/box", { date });
    }

    // ----- Feedbacks & questions -----
    case "get_feedbacks": {
      const params: Record<string, string> = {};
      if (args.isAnswered !== undefined) params.isAnswered = String(args.isAnswered);
      if (args.take) params.take = String(args.take);
      if (args.skip !== undefined) params.skip = String(args.skip);
      if (args.order) params.order = String(args.order);
      return client.get(HOSTS.feedbacks, "/api/v1/feedbacks", params);
    }

    case "reply_feedback":
      return client.post(HOSTS.feedbacks, "/api/v1/feedbacks/answer", {
        id: args.id,
        text: args.text,
      });

    case "get_questions": {
      const params: Record<string, string> = {
        isAnswered: String(args.isAnswered ?? false),
        take: String((args.take as number) ?? 100),
        skip: String((args.skip as number) ?? 0),
      };
      if (args.order) params.order = String(args.order);
      return client.get(HOSTS.feedbacks, "/api/v1/questions", params);
    }

    case "reply_question":
      return client.patch(HOSTS.feedbacks, "/api/v1/questions", {
        id: args.id,
        answer: { text: args.text },
        state: (args.state as string) ?? "wbRu",
      });

    // ----- Returns -----
    case "get_returns": {
      const params: Record<string, string> = { is_archive: String(args.isArchive ?? false) };
      if (args.limit !== undefined) params.limit = String(args.limit);
      if (args.offset !== undefined) params.offset = String(args.offset);
      if (args.nmId !== undefined) params.nm_id = String(args.nmId);
      return client.get(HOSTS.returns, "/api/v1/claims", params);
    }

    // ----- Advertising -----
    case "get_balance":
      return client.get(HOSTS.advert, "/adv/v1/balance", undefined, {
        limiterKey: LIMITER_KEYS.advertBalance,
      });

    case "list_campaigns":
      return client.get(HOSTS.advert, "/adv/v1/promotion/count");

    case "get_campaign_stats": {
      const ids = (args.campaignIds as number[]).join(",");
      return client.get(HOSTS.advert, "/adv/v3/fullstats", {
        ids,
        beginDate: toDateOnly(args.dateFrom as string),
        endDate: toDateOnly(args.dateTo as string),
      });
    }

    default:
      throw new Error(`Unknown tool: ${name as string}`);
  }
}
