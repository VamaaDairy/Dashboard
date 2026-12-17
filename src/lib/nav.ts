/**
 * The sidebar, split into sections (Plant, Logistics, D2C, WhatsApp, Distributor & Retail, Pricing,
 * Accounts, HR, Masters, MIS, Admin). All sections show one under the other, each opening and closing on its own,
 * with a search box above them. A page can sit in more than one section (Labour in Plant and HR; every dashboard under
 * the page it belongs to and again in MIS); the section that opens by itself is then the one you used last.
 *
 * Orders pages that are still empty placeholders never show in a working section. Which pages are
 * placeholders comes from src/lib/nav-unbuilt.json - after building one, run `node scripts/nav-audit.mjs`
 * and add it to the section where it belongs. The "Not in use" pages were removed on 10 Dec 2026.
 */
import {
  BadgePercent, BarChart3, Beaker, Bike, Boxes, CalendarDays, ClipboardCheck, Contact, Cylinder, Database, Droplets, Factory,
  Briefcase, FileClock, FileDown, Fuel, HardHat, Home, MapPinned, MessageCircle, Network, Package, PackageCheck, PackageSearch,
  ReceiptText, Route, Scale, Settings2, ShoppingBag, Smartphone, Star, Store, Tags, Target, Truck, UserPlus, Users, Wallet, Warehouse, Waypoints, Zap,
  Bell,
} from "lucide-react";
import ordersSidebar from "@/lib/orders/sidebar.json";
import unbuilt from "@/lib/nav-unbuilt.json";

export interface NavLeaf { href: string; key: string; label: string; exact?: boolean }
export interface NavItem {
  href: string; key: string; label: string; icon: React.ElementType; exact?: boolean;
  /** shown only to the owner, whatever the access levels say */
  ownerOnly?: boolean;
  children?: NavLeaf[];
}
export interface NavGroup { label: string; items: NavItem[]; /** rate & master classes from the model go here */ classes?: boolean }
export interface NavSection { id: string; label: string; icon: React.ElementType; groups: NavGroup[]; ownerOnly?: boolean }

export const CLASS_ICONS: Record<string, React.ElementType> = {
  milk_batch: Droplets, ingredient: Beaker, packaging: Boxes, recipe: Package, product: Package,
};

/* ---------- Orders module pages ---------- */
type OrdersGroup = { group: string; items: Array<{ label: string; route: string; url: string }> };
const ORDERS_GROUPS = (ordersSidebar as { groups: OrdersGroup[] }).groups;
const ORDERS_LABEL = new Map<string, string>();
for (const g of ORDERS_GROUPS) for (const i of g.items) {
  const slug = i.url.slice(1);
  if (!ORDERS_LABEL.has(slug)) ORDERS_LABEL.set(slug, i.label);
}
const STUBS = new Set<string>(unbuilt.stubs);
const humanize = (slug: string) =>
  slug.replace(/^fp|^tc/, (m) => m.toUpperCase() + " ").replace(/[-_]/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2").replace(/^./, (c) => c.toUpperCase()).trim();
const ordersLeaf = (slug: string, label?: string): NavLeaf =>
  ({ href: `/orders/${slug}`, key: `fp.${slug}`, label: label ?? ORDERS_LABEL.get(slug) ?? humanize(slug) });
/** An Orders sub-menu; placeholder pages are dropped. */
const orders = (label: string, icon: React.ElementType, slugs: Array<string | [string, string]>): NavItem | null => {
  const children = slugs
    .map((s) => (typeof s === "string" ? ordersLeaf(s) : ordersLeaf(s[0], s[1])))
    .filter((l) => !STUBS.has(l.href.slice("/orders/".length)));
  return children.length ? { href: children[0].href, key: `orders.${label}`, label, icon, children } : null;
};
const items = (...list: Array<NavItem | null>) => list.filter((i): i is NavItem => !!i);

/* ---------- building blocks; some appear in more than one section ---------- */
// Plant
const milkIn: NavItem = {
  href: "/procurement/vamaa", key: "procurement", label: "Milk in", icon: Droplets,
  children: [
    { href: "/procurement/vamaa", key: "procurement.collections", label: "Collections" },
    { href: "/procurement/rate-chart", key: "procurement.rates", label: "Rate chart" },
  ],
};
const labour: NavItem = { href: "/labour", key: "labour", label: "Labour", icon: HardHat };
// Logistics
const pod: NavItem = { href: "/pod", key: "grn", label: "POD", icon: PackageCheck };
// Distributor & Retail
const distAppOrders: NavItem = {
  href: "/app-orders/distributors", key: "apporders", label: "App orders", icon: Smartphone,
  children: [
    { href: "/app-orders/distributors", key: "apporders", label: "Distributors" },
    { href: "/app-orders/dispatch", key: "apporders", label: "Dispatch" },
    { href: "/app-orders/new-customers", key: "apporders", label: "New customers" },
    { href: "/app-orders/notifications", key: "apporders", label: "Notifications" },
  ],
};
// Retailer app orders live in the Retailer section, kept separate from the Distributor flow.
const retailerAppOrders: NavItem = {
  href: "/app-orders/retailers", key: "apporders", label: "App orders", icon: Smartphone,
  children: [{ href: "/app-orders/retailers", key: "apporders", label: "Retailers" }],
};
// The old ERP order lists and its Sales & stock pages (primary / secondary sales, stock, sales returns, collections,
// tasks) are gone from the sidebar: nothing is entered there. App orders classifies every order.
// The Customer Master (/customers) is the one list of customers; the old Customer Masters screen
// (/orders/distribution) sends people there.
// One entry, the same wherever it shows (Masters, Distributor & Retail).
const customerMaster: NavItem = {
  href: "/customers/distributors", key: "customers", label: "Customer Master", icon: Contact,
  children: [
    { href: "/customers/super-stockists", key: "customers", label: "Super stockists" },
    { href: "/customers/distributors", key: "customers", label: "Distributors (GT / ATP)" },
    { href: "/customers/mfs", key: "customers", label: "MFS" },
    { href: "/customers/chains", key: "customers", label: "Chains (many stores, one bill)" },
    { href: "/customers/institutions", key: "customers", label: "Institutions" },
    { href: "/customers/pt", key: "customers", label: "PT / Parlours" },
    { href: "/customers/retailers", key: "customers", label: "Retailers" },
    { href: "/customers/duplicates", key: "customers", label: "Same mobile twice" },
  ],
};
const customerSetup = orders("Customer targets, types & routes", Contact, ["customerTarget", "customerTypeMaster", "customerRouteMapping"]);
// Distributor and Retailer are two separate sidebar sections. Each has its own customer master and app product list;
// the consolidated Customer / Product Masters (all channels together) stay under the Masters section.
const distributorCustomers: NavItem = {
  href: "/customers/distributors", key: "customers", label: "Customer Master", icon: Contact,
  children: [
    { href: "/customers/super-stockists", key: "customers", label: "Super stockists" },
    { href: "/customers/distributors", key: "customers", label: "Distributors (GT / ATP)" },
    { href: "/customers/mfs", key: "customers", label: "MFS" },
    { href: "/customers/chains", key: "customers", label: "Chains (many stores, one bill)" },
    { href: "/customers/institutions", key: "customers", label: "Institutions" },
    { href: "/customers/pt", key: "customers", label: "PT / Parlours" },
    { href: "/customers/duplicates", key: "customers", label: "Same mobile twice" },
  ],
};
const retailerCustomers: NavItem = {
  href: "/customers/retailers", key: "customers", label: "Customer Master", icon: Contact,
  children: [
    { href: "/customers/retailers", key: "customers", label: "Retailers" },
    { href: "/customers/duplicates", key: "customers", label: "Same mobile twice" },
  ],
};
const distributorProducts: NavItem = {
  href: "/product-master/distributor", key: "productmaster", label: "App products", icon: PackageSearch,
  children: [{ href: "/product-master/distributor", key: "productmaster.distributor", label: "Distributor app" }],
};
const retailerProducts: NavItem = {
  href: "/product-master/retail", key: "productmaster", label: "App products", icon: PackageSearch,
  children: [{ href: "/product-master/retail", key: "productmaster.retail", label: "Retail app" }],
};
const distMarketing: NavItem = {
  href: "/app-orders/marketing/offers", key: "shop", label: "Marketing", icon: BadgePercent,
  children: [
    { href: "/app-orders/marketing/offers", key: "shop", label: "Offers" },
    { href: "/app-orders/marketing/banners", key: "shop", label: "Banners" },
  ],
};
// The old staff list (employeecustomermaster), attendance and leave pages are replaced by the Employee Master and
// the Employee app's Attendance and Leave, so they are left out.
// The Employee Master (/employees) is the one list of employees; the old Employee Profile screen (/orders/staffs)
// sends people there.
const salesTeam = orders("Sales team", Users, ["employeefaceregistration", "employeeTarget", "catalogue", "lms"]);
// One entry, the same wherever it shows (Masters, HR).
const employeeMaster: NavItem = {
  href: "/employees/salesforce", key: "employees", label: "Employee Master", icon: Users,
  children: [
    { href: "/employees/salesforce", key: "employees", label: "Salesforce" },
    { href: "/employees/plant", key: "employees", label: "Plant" },
    { href: "/employees/office", key: "employees", label: "Office" },
    { href: "/employees/unset", key: "employees", label: "Not placed yet" },
    { href: "/employees/departments", key: "employees", label: "Departments" },
  ],
};
const salesMasters = orders("Masters", Database, ["designationMaster", "channelMaster", "categoryMaster", "taxMaster", "stateMaster", "cityMaster", "divisionMaster", ["communicationCredit", "CRM credits"]]);
// Download reports hub (Recibo-style "Download Reports"): every master & report as a file, in one place
const downloadReports: NavItem = { href: "/reports/downloads", key: "reports", label: "Download reports", icon: FileDown };
// Pricing
const priceList: NavItem = { href: "/price-list", key: "pricelist", label: "Prices", icon: Tags };
// Accounts
const outstandings: NavItem = {
  href: "/outstandings", key: "outstandings", label: "Outstandings", icon: Scale,
  children: [
    { href: "/outstandings", key: "outstandings", label: "Outstandings", exact: true },
    { href: "/outstandings/statements", key: "outstandings", label: "Statements" },
  ],
};
// in this project a credit note IS a sales return (Tally books them as Sales Return vouchers)
const creditNotes: NavItem = { href: "/credit-note", key: "creditnote", label: "Sales returns register", icon: ReceiptText };
const cnManagement: NavItem = {
  href: "/cn", key: "cn", label: "Complaints & sales returns", icon: ClipboardCheck,
  children: [
    { href: "/cn", key: "cn", label: "All complaints", exact: true },
    { href: "/cn/approvals", key: "cn.approve", label: "Approvals" },
    { href: "/cn/finance", key: "cn.finance", label: "Issue sales returns" },
    { href: "/cn/returns", key: "cn", label: "Sales returns → Tally file" },
  ],
};
// Dashboards: each sits in its own section and again in MIS
const dash = {
  milkIn: { href: "/procurement/dashboard", key: "procurement.dashboard", label: "Milk in", icon: Droplets } as NavItem,
  tanks: { href: "/tanks/dashboard", key: "tanks.dashboard", label: "Tanks", icon: Cylinder } as NavItem,
  production: { href: "/daily/dashboard", key: "production.dashboard", label: "Production", icon: CalendarDays } as NavItem,
  byProduct: { href: "/reports", key: "reports", label: "Production by product", icon: Factory } as NavItem,
  fuel: { href: "/fuel/dashboard", key: "fuel.dashboard", label: "Fuel", icon: Fuel } as NavItem,
  d2cSales: {
    href: "/d2c/sales", key: "d2c", label: "D2C sales", icon: ShoppingBag,
    children: [
      { href: "/d2c/sales", key: "d2c.sales", label: "Sales dashboard" },
      { href: "/d2c/reports", key: "d2c.reports", label: "Sales reports" },
    ],
  } as NavItem,
  distSales: orders("Distributor sales", BarChart3, ["primarySalesReport", "secondarySalesReport", ["orderBookingReport", "Secondary order booking"]]),
  fieldActivity: orders("Field activity", MapPinned, ["activity", "customerActivity", "customerLocation"]),
  kpi: orders("KPI", Target, ["kpiTargets"]),
  creditNotes: { href: "/credit-note/dashboard", key: "creditnote.dashboard", label: "Sales returns register", icon: ReceiptText } as NavItem,
  cn: { href: "/cn/dashboard", key: "cn.dashboard", label: "Complaints & sales returns", icon: ClipboardCheck } as NavItem,
};

/** A dashboard as a sub-page right under the data-entry page it belongs to. */
const dashLeaf = (d: NavItem, label = "Dashboard"): NavLeaf => ({ href: d.href, key: d.key, label });

/* ---------- the sections ---------- */
const WORKING: NavSection[] = [
  {
    id: "plant", label: "Plant & Production", icon: Factory,
    groups: [
      { label: "Overview", items: [{ href: "/", key: "today", label: "Today", icon: Home, exact: true }] },
      {
        label: "Milk procurement",
        items: [
          { ...milkIn, children: [...milkIn.children!, dashLeaf(dash.milkIn)] },
          { href: "/farmers", key: "farmers", label: "Farmers", icon: Contact },
          {
            href: "/tanks", key: "tanks", label: "Tanks", icon: Cylinder,
            children: [{ href: "/tanks", key: "tanks", label: "Daily", exact: true }, dashLeaf(dash.tanks)],
          },
        ],
      },
      {
        label: "Store",
        items: [
          {
            href: "/store", key: "store", label: "Store", icon: Warehouse,
            children: [
              { href: "/store", key: "store", label: "Stock", exact: true },
              { href: "/store/items", key: "store.items", label: "Categories & items" },
              { href: "/store/in", key: "store.in", label: "Stock in" },
              { href: "/store/out", key: "store.out", label: "Stock out" },
              { href: "/store/ledger", key: "store.ledger", label: "Ledger" },
            ],
          },
        ],
      },
      {
        label: "Production",
        items: [
          {
            href: "/daily", key: "production", label: "Production", icon: CalendarDays,
            children: [
              { href: "/daily", key: "production", label: "Daily batches", exact: true },
              { href: "/daily/products", key: "production.products", label: "Products & ingredients" },
              dashLeaf(dash.production),
            ],
          },
        ],
      },
      {
        label: "Packaging",
        items: [
          {
            href: "/daily/sku", key: "production.sku", label: "Packaging", icon: Boxes,
            children: [
              { href: "/daily/sku", key: "production.sku", label: "SKU packing" },
              { href: "/daily/batches", key: "production.batches", label: "Batches" },
              { href: "/daily/stock", key: "production.stock", label: "Stock (batch-wise)" },
              { href: "/c/packaging", key: "masters", label: "Packing material" },
              dashLeaf(dash.byProduct, "Dashboard (per SKU)"),
            ],
          },
        ],
      },
      {
        label: "Fuel",
        items: [
          {
            href: "/fuel/production", key: "fuel", label: "Fuel", icon: Fuel,
            children: [
              { href: "/fuel/production", key: "fuel.production", label: "Production in plant" },
              { href: "/fuel/milk-to-plant", key: "fuel.milk", label: "Milk to plant" },
              { href: "/fuel/delivery", key: "fuel.delivery", label: "Delivery outside plant" },
              dashLeaf(dash.fuel),
            ],
          },
        ],
      },
      {
        label: "Others",
        items: [
          labour,
          { href: "/electricity", key: "electricity", label: "Electricity", icon: Zap },
        ],
      },
      { label: "Rates & masters", items: [], classes: true },
    ],
  },
  {
    id: "logistics", label: "Logistics", icon: Truck,
    groups: [
      {
        label: "Transport & fuel",
        items: [
          {
            href: "/transport/milk-to-plant", key: "transport", label: "Transport", icon: Truck,
            children: [
              { href: "/transport/milk-to-plant", key: "transport.milk", label: "Milk to plant" },
              { href: "/transport/delivery", key: "transport.delivery", label: "Delivery outside plant" },
            ],
          },
          {
            href: "/fuel/milk-to-plant", key: "fuel", label: "Fuel", icon: Fuel,
            children: [
              { href: "/fuel/milk-to-plant", key: "fuel.milk", label: "Milk to plant" },
              { href: "/fuel/delivery", key: "fuel.delivery", label: "Delivery outside plant" },
              dashLeaf(dash.fuel),
            ],
          },
        ],
      },
      {
        label: "Delivery",
        items: [
          {
            // the orders MIS has sent from its route and demand sheets (MIS -> Orders): fixed, read-only here
            href: "/route-orders/fixed", key: "routeorders.fixed", label: "Route orders", icon: Route,
            children: [
              { href: "/route-orders/fixed", key: "routeorders.fixed", label: "Fixed orders", exact: true },
              { href: "/route-orders/fixed/demand", key: "routeorders.fixed", label: "Fixed demand" },
              { href: "/route-orders/billing", key: "routeorders.billing", label: "Sales invoices" },
              { href: "/route-orders/masters", key: "routeorders.masters", label: "Customers & products" },
            ],
          },
          // after MIS sends them: the fixed orders go on trips, and the trips run in the Delivery app
          // (the same pages as Distributor & Retail -> App orders -> Dispatch)
          {
            href: "/app-orders/dispatch", key: "apporders", label: "Dispatch", icon: Waypoints,
            children: [
              { href: "/app-orders/dispatch", key: "apporders", label: "Plan", exact: true },
              { href: "/app-orders/dispatch/live", key: "apporders", label: "Live" },
              { href: "/app-orders/dispatch/load", key: "apporders", label: "Load sheet" },
              { href: "/app-orders/dispatch/trips", key: "apporders", label: "Trips" },
              { href: "/app-orders/dispatch/routes", key: "apporders", label: "Routes" },
              { href: "/app-orders/dispatch/reports", key: "apporders", label: "Reports" },
            ],
          },
          pod,
          // the transporters' accounts (the delivery partners page, showing transporters only)
          { href: "/shop-orders/riders?kind=transporter", key: "shop", label: "Transporters", icon: Truck },
        ],
      },
    ],
  },
  {
    id: "d2c", label: "D2C", icon: ShoppingBag,
    groups: [
      {
        label: "Orders",
        items: [
          {
            href: "/shop-orders", key: "shop", label: "D2C orders", icon: Store,
            children: [
              { href: "/shop-orders", key: "shop", label: "Orders", exact: true },
              { href: "/shop-orders/subscriptions", key: "shop", label: "Subscriptions" },
              { href: "/shop-orders/autopay", key: "shop", label: "Autopay" },
              { href: "/shop-orders/notifications", key: "shop", label: "Notifications" },
            ],
          },
          dash.d2cSales,
          // complaints raised in the Gaia app, through to the refund or rejection
          { href: "/cn?source=d2c", key: "cn", label: "Complaints", icon: ClipboardCheck },
        ],
      },
      {
        label: "Delivery",
        items: [
          {
            href: "/shop-orders/riders", key: "shop", label: "Riders", icon: Bike,
            children: [
              { href: "/shop-orders/riders", key: "shop", label: "Riders" },
              { href: "/shop-orders/live", key: "shop", label: "Live map" },
            ],
          },
        ],
      },
      {
        label: "Customers & catalogue",
        items: [
          {
            href: "/d2c/customers", key: "d2c.customers", label: "Customers", icon: Contact,
            children: [
              { href: "/d2c/customers", key: "d2c.customers", label: "Customer Master" },
              { href: "/shop-orders/deletion-requests", key: "shop", label: "Deletion requests" },
            ],
          },
          {
            href: "/product-master/d2c", key: "productmaster.d2c", label: "Catalogue", icon: PackageSearch,
            children: [
              { href: "/product-master/d2c", key: "productmaster.d2c", label: "App products" },
            ],
          },
          {
            href: "/shop-orders/offers", key: "shop", label: "Marketing", icon: BadgePercent,
            children: [
              { href: "/shop-orders/offers", key: "shop", label: "Offers" },
              { href: "/shop-orders/banners", key: "shop", label: "Banners" },
              { href: "/shop-orders/referrals", key: "shop", label: "Refer & Earn" },
            ],
          },
        ],
      },
    ],
  },
  {
    id: "whatsapp", label: "WhatsApp", icon: MessageCircle,
    groups: [
      {
        label: "WhatsApp shop",
        items: [
          { href: "/whatsapp/chats", key: "whatsapp", label: "Chats", icon: MessageCircle },
          { href: "/whatsapp/orders", key: "whatsapp", label: "Orders", icon: ShoppingBag },
          { href: "/whatsapp/reviews", key: "whatsapp", label: "Reviews", icon: Star },
        ],
      },
      {
        label: "Setup",
        items: [
          { href: "/whatsapp/products", key: "whatsapp", label: "Catalog & setup", icon: PackageSearch },
        ],
      },
    ],
  },
  {
    id: "distributor", label: "Distributor", icon: Network,
    groups: [
      {
        label: "Orders",
        // complaints from the Distributors app and sales officers, through to the credit note, sales return or rejection
        items: items(distAppOrders, dash.distSales, { href: "/cn?source=trade", key: "cn", label: "Complaints", icon: ClipboardCheck }, downloadReports),
      },
      {
        label: "Customers & products",
        items: items(distributorCustomers, customerSetup, distributorProducts, distMarketing),
      },
    ],
  },
  {
    // Retailers as their own section. Retailer orders are not a focus yet, so this is the retailer master and the
    // retail app catalogue only - no orders group.
    id: "retailer", label: "Retailer", icon: Store,
    groups: [
      {
        // retailer app orders, separate from the distributor flow (not the main focus yet)
        label: "Orders",
        items: items(retailerAppOrders),
      },
      {
        label: "Customers & products",
        items: items(retailerCustomers, retailerProducts),
      },
    ],
  },
  {
    // the field sales force (the Gaia Salesforce app): the officers, the distributors and retailers under them, and
    // the beats they cover. The old PHP pages (targets, KPI, face registration, catalogue, LMS, city categories,
    // display audits, field activity, promoters) held no data and are left out.
    id: "salesforce", label: "Salesforce", icon: MapPinned,
    groups: [
      {
        label: "Sales team",
        items: [
          { href: "/salesforce", key: "salesforce", label: "Sales team", icon: Network, exact: true },
          { href: "/salesforce/activity", key: "salesforce", label: "Field activity", icon: MapPinned },
          { href: "/orders/beat", key: "fp.beat", label: "Beats", icon: Route },
        ],
      },
      {
        label: "Sales & targets",
        items: [
          { href: "/salesforce/sales", key: "salesforce", label: "Sales", icon: BarChart3 },
          { href: "/salesforce/targets", key: "salesforce.targets", label: "Targets", icon: Target },
        ],
      },
      {
        label: "App",
        items: [
          { href: "/salesforce/notifications", key: "salesforce", label: "Notifications", icon: Bell },
        ],
      },
    ],
  },
  {
    id: "pricing", label: "Pricing", icon: Tags,
    groups: [
      { label: "Prices", items: [priceList] },
      { label: "Names", items: [{ href: "/product-names", key: "productnames", label: "Product names check", icon: ClipboardCheck }] },
      {
        label: "Milk purchase",
        items: [{ href: "/procurement/rate-chart", key: "procurement.rates", label: "Milk rate chart", icon: Droplets }],
      },
    ],
  },
  {
    id: "accounts", label: "Accounts", icon: Wallet,
    groups: [
      {
        label: "Accounts",
        items: [
          outstandings,
          pod,
          // the same page as Delivery -> Route orders -> Sales invoices: the day's fixed orders as invoices, one Tally XML
          { href: "/route-orders/billing", key: "routeorders.billing", label: "Sales invoices", icon: ReceiptText },
          { ...creditNotes, children: [{ href: "/credit-note", key: "creditnote", label: "All sales returns", exact: true }, dashLeaf(dash.creditNotes)] },
          { ...cnManagement, children: [...cnManagement.children!, dashLeaf(dash.cn)] },
        ],
      },
    ],
  },
  {
    id: "hr", label: "HR", icon: Briefcase,
    groups: [
      {
        label: "Employees",
        items: [
          employeeMaster,
          {
            href: "/employee-app", key: "emp", label: "Employee app", icon: Users,
            children: [
              { href: "/employee-app", key: "emp", label: "Overview", exact: true },
              { href: "/employee-app/live", key: "emp.live", label: "Live team" },
              { href: "/employee-app/attendance", key: "emp.attendance", label: "Attendance" },
              { href: "/employee-app/leaves", key: "emp.leaves", label: "Leave" },
              { href: "/employee-app/claims", key: "emp.claims", label: "Reimbursements" },
              { href: "/employee-app/notices", key: "emp.notices", label: "Notices" },
              { href: "/employee-app/payslips", key: "emp.payslips", label: "Salary slips" },
              { href: "/employee-app/requests", key: "emp.requests", label: "Requests" },
              { href: "/employee-app/accounts", key: "emp.accounts", label: "Accounts & sites" },
            ],
          },
          labour,
        ],
      },
      { label: "Field sales team", items: items(salesTeam) },
    ],
  },
  {
    // the masters in one place; the same pages also sit in the sections that use them
    id: "masters", label: "Masters", icon: Database,
    groups: [
      {
        label: "Employee Master",
        items: items(
          employeeMaster,
          salesTeam && { ...salesTeam, label: "Field staff setup" },
          { href: "/employee-app/accounts", key: "emp.accounts", label: "Employee app accounts", icon: Smartphone },
          { href: "/users", key: "", label: "Dashboard users", icon: UserPlus, ownerOnly: true },
        ),
      },
      {
        label: "Customer Master",
        items: items(
          customerMaster,
          customerSetup,
          { href: "/route-orders/masters", key: "routeorders.masters", label: "Route customers & products", icon: Route },
        ),
      },
      {
        label: "Product Master",
        items: items(
          {
            href: "/product-master/d2c", key: "productmaster", label: "App product lists", icon: PackageSearch,
            children: [
              { href: "/product-master/d2c", key: "productmaster.d2c", label: "D2C" },
              { href: "/product-master/retail", key: "productmaster.retail", label: "Retailer" },
              { href: "/product-master/distributor", key: "productmaster.distributor", label: "Wholesale (Distributors)" },
            ],
          },
          orders("Product details", Package, [["fpproducts", "Tax, unit & codes (all SKUs)"], "categoryMaster", "taxMaster"]),
          { href: "/product-names", key: "productnames", label: "Product names check", icon: ClipboardCheck },
        ),
      },
    ],
  },
  {
    id: "mis", label: "MIS", icon: BarChart3,
    groups: [
      { label: "Downloads", items: [downloadReports] },
      { label: "Sales", items: items(dash.distSales, dash.fieldActivity, dash.kpi) },
      {
        label: "Orders",
        items: [
          { href: "/route-orders/products", key: "routeorders", label: "Demand sheet", icon: Boxes },
          { href: "/route-orders", key: "routeorders", label: "Route sheet", icon: Route, exact: true },
        ],
      },
      { label: "Accounts", items: [dash.creditNotes, dash.cn] },
      { label: "Distributor & retail orders", items: items(distAppOrders) },
      { label: "Distributor & retail masters", items: items(customerMaster, customerSetup, salesMasters) },
      { label: "Distributor & retail prices", items: [priceList] },
    ],
  },
  {
    id: "admin", label: "Admin", icon: Settings2,
    groups: [
      {
        label: "Sales masters",
        items: items(
          salesMasters,
          orders("Integration status", Network, ["firmsStatus", "productsStatus", "billsStatus", "transactionStatus", "bookorderstatus", "intgBookingOrderStatus"]),
        ),
      },
      {
        label: "System",
        items: [
          { href: "/product-names", key: "productnames", label: "Product names check", icon: Tags },
          { href: "/audit", key: "audit", label: "Change log", icon: FileClock },
          { href: "/hierarchy", key: "", label: "Hierarchy (employees & customers)", icon: Network, ownerOnly: true },
          { href: "/users", key: "", label: "Users", icon: UserPlus, ownerOnly: true },
        ],
      },
    ],
  },
];

export const SECTIONS: NavSection[] = WORKING;

/**
 * The section a path belongs to, else null. A page linked from several sections stays in
 * `current` when that is one of them; otherwise the first section with the closest link wins.
 */
export function sectionFor(pathname: string, current?: string | null, classesHref = "/c/"): string | null {
  if (pathname.startsWith(classesHref)) return "plant";
  const hits = new Map<string, number>();
  for (const s of SECTIONS) for (const g of s.groups) for (const i of g.items) {
    for (const h of [i.href, ...(i.children ?? []).map((c) => c.href)]) {
      const hit = h === "/" ? pathname === "/" : pathname === h || pathname.startsWith(h + "/");
      if (hit && h.length > (hits.get(s.id) ?? -1)) hits.set(s.id, h.length);
    }
  }
  if (!hits.size) return null;
  const longest = Math.max(...hits.values());
  if (current && hits.get(current) === longest) return current;
  return [...hits].find(([, len]) => len === longest)![0];
}
