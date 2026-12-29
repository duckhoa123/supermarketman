import { useEffect, useState, type ReactNode } from "react";
import { useLocation } from "react-router-dom";
import AssistantDock, { type Popup } from "./AssistantDock";
import type { ChatConfig, Notice } from "./ChatPanel";
import { useApp } from "../context";
import { api, chatPath, type AlertRow, type Me } from "../lib/api";

const RESTAURANT_TOOLS: Record<string, string> = {
  get_sales_summary: "Checked sales",
  get_sales_breakdown: "Broke down sales",
  get_top_items: "Ranked menu items",
  get_inventory: "Checked stock",
  get_orders: "Looked at orders",
  get_tables: "Checked tables",
  get_reviews: "Read reviews",
  propose_review_reply: "Drafted a reply",
  propose_low_stock_threshold: "Prepared a stock alert",
  propose_alert_rule: "Prepared an alert",
  get_forecast: "Forecast the coming days",
  get_report: "Built a report",
  get_labour: "Checked labour cost",
  get_food_cost: "Checked food cost",
  get_purchase_orders: "Checked supplier orders",
  propose_purchase_orders: "Drafted supplier orders",
  get_bookings: "Checked bookings",
  get_guests: "Looked at guests",
  get_marketing_insights: "Gathered marketing facts",
  get_app_orders: "Checked app orders",
  get_receiving_log: "Checked deliveries",
  get_price_changes: "Checked supplier prices",
  get_price_history: "Looked up price history",
  propose_menu_items: "Prepared menu items",
  propose_menu_item_change: "Prepared a menu change",
  propose_inventory_item: "Prepared an inventory item",
  propose_waste: "Prepared a waste entry",
  propose_table_booking: "Prepared a booking",
  propose_prep_list: "Prepared a prep list",
  read_photo: "Read your photo",
  remember: "Saved a note",
  forget: "Forgot a note",
};

const RESTAURANT_STARTERS = [
  "How did we go yesterday compared with last week?",
  "How busy will this weekend be, and what should we prep?",
  "What's running low? Draft the supplier orders.",
  "Which supplier prices went up this month?",
  "What was labour as a % of sales last week?",
  "Plan a promotion for our slowest night.",
];

export const stripSpeaker = (title: string) => title.replace(/^[^:]{1,60}:\s*/, ""); // the avatar shows who's speaking

/** What the manager says when it pops up: the unread alerts, or a short hello when all is quiet. */
function greetingFor(alerts: AlertRow[], firstName: string, place: string, agentName: string): Popup {
  const hour = new Date().getHours();
  const hello = `${hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening"}${firstName ? `, ${firstName}` : ""}!`;
  if (!alerts.length) {
    return { greeting: hello, text: `All quiet at ${place} right now. I'll pop up if anything needs you.`, quiet: true };
  }
  const n = alerts.length;
  return {
    greeting: hello,
    text: `${n >= 20 ? "20+" : n} new ${n === 1 ? "alert needs" : "alerts need"} a look:`,
    lines: alerts.slice(0, 3).map((a) => stripSpeaker(a.title)),
    more: n > 3 ? n - 3 : 0,
    actions: [
      { label: "See alerts", to: "/alerts", primary: true },
      { label: `Ask ${agentName}`, ask: "What needs my attention today, most important first?" },
    ],
  };
}

/** The Restaurant Manager's chat: who it is, what it can look at, and how it opens. */
export function useRestaurantChat(): ChatConfig {
  const { location, me } = useApp();
  const profile = me.agents.find((a) => a.agent === "restaurant_manager");
  return {
    path: chatPath("restaurant_manager", location.id),
    profile,
    greeting: `Hi, I'm ${profile?.display_name ?? "your manager"}. Ask me anything about ${location.name}: sales, stock, staff, suppliers, bookings or reviews. I can also add menu items, log waste, book tables and make prep lists, or read a photo of an invoice or receipt. I always check with you before anything changes.`,
    starters: RESTAURANT_STARTERS,
    toolLabels: RESTAURANT_TOOLS,
    placeholder: `Message ${profile?.display_name ?? "your manager"}`,
    locationId: location.id,
    allowDeep: true,
    photosPath: `/locations/${location.id}/chat/photos`,
  };
}

/** The Restaurant Manager, in the corner of every restaurant screen (on phones, not on its home, where the chat
 * is the page).
 * Opens with anything it noticed on its own. */
export function RestaurantDock({ homeIsChat = false, children }: {
  /** The phone layout, where "/" is the chat itself, so the corner button stays out of the way there. */
  homeIsChat?: boolean;
  children: ReactNode;
}) {
  const { location, me, refreshUnread } = useApp();
  const config = useRestaurantChat();
  const { pathname } = useLocation();
  const [notices, setNotices] = useState<Notice[]>([]);
  const [popup, setPopup] = useState<Popup | null>(null);
  const firstName = (me.name ?? "").trim().split(/\s+/)[0];
  const agentName = config.profile?.display_name ?? "me";

  useEffect(() => {
    api<{ alerts: AlertRow[] }>(`/locations/${location.id}/alerts?unread_only=true&limit=20`)
      .then((r) => {
        setPopup(greetingFor(r.alerts, firstName, location.name, agentName));
        setNotices(
          r.alerts
            .filter((a) => a.kind === "price_change")
            .slice(0, 3)
            .map((a) => ({
              id: a.id,
              title: stripSpeaker(a.title),
              body: a.body,
              ask: `About "${stripSpeaker(a.title)}": how much will this cost us, and what are our options?`,
            }))
        );
      })
      .catch(() => undefined);
  }, [location.id, firstName, location.name, agentName]);

  function dismiss(id: string) {
    setNotices((n) => n.filter((x) => x.id !== id));
    void api(`/locations/${location.id}/alerts/${id}/read`, { method: "POST", body: {} }).then(refreshUnread);
  }

  return (
    <AssistantDock config={{ ...config, placeholder: "Ask about sales, stock, staff…", notices, onDismissNotice: dismiss }}
      popup={popup} hidden={homeIsChat && pathname === "/"}>
      {children}
    </AssistantDock>
  );
}

const CUSTOMER_TOOLS: Record<string, string> = {
  search_restaurants: "Searched restaurants",
  get_menu: "Read the menu",
  propose_order: "Prepared your order",
  get_my_orders: "Checked your orders",
  propose_booking: "Prepared a booking",
  get_my_bookings: "Checked your bookings",
  get_nutrition: "Checked your day",
  log_food: "Logged food",
  propose_nutrition_goals: "Suggested goals",
  remember: "Saved a note",
  forget: "Forgot a note",
};

const DRIVER_TOOLS: Record<string, string> = {
  get_my_deliveries: "Checked your jobs",
  get_shift: "Checked your shift",
  get_my_stats: "Added up your numbers",
  get_busy_areas: "Checked busy areas",
  remember: "Saved a note",
  forget: "Forgot a note",
};

/** The Customer agent's or the Driver Assistant's chat. */
export function personalChat(me: Me, agent: "customer" | "driver"): ChatConfig {
  const profile = me.agents.find((a) => a.agent === agent);
  const name = profile?.display_name ?? (agent === "customer" ? "your food assistant" : "your driver assistant");
  const config =
    agent === "customer"
      ? {
          path: chatPath("customer"),
          greeting: `Hi, I'm ${name}. Tell me what you feel like and I'll find it, order it or book it, and keep track of your goals.`,
          starters: [
            "Find me a vegetarian dinner under 700 calories near me",
            "What's good for pickup that's open now?",
            "Book a table for 4 on Saturday at 7pm",
            "How am I doing against my protein goal today?",
            "Where's my order?",
          ],
          toolLabels: CUSTOMER_TOOLS,
          placeholder: "What are you in the mood for?",
          shareLocation: true,
        }
      : {
          path: chatPath("driver"),
          greeting: `Hi, I'm ${name}. Ask about your jobs, where it's busy, or your week. Mark jobs done with the buttons on Jobs.`,
          starters: [
            "What's my next stop?",
            "Where is it busy right now?",
            "How many deliveries per hour have I done this week?",
            "How close am I to my weekly goal?",
          ],
          toolLabels: DRIVER_TOOLS,
          placeholder: "Ask about your jobs or your week",
        };
  return { ...config, profile };
}

/** The Customer agent or the Driver Assistant, in the corner of every screen of that app except its home. */
export function PersonalDock({ me, agent, homeIsChat = false, children }: {
  me: Me;
  agent: "customer" | "driver";
  homeIsChat?: boolean;
  children: ReactNode;
}) {
  const { pathname } = useLocation();
  return (
    <AssistantDock config={personalChat(me, agent)} hidden={homeIsChat && pathname === "/"}>
      {children}
    </AssistantDock>
  );
}
