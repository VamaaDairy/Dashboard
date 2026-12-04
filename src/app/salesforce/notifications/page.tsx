import { NotificationsView } from "@/components/shop/NotificationsView";

export const dynamic = "force-dynamic";

/** Salesforce > Notifications: push to the Gaia Salesforce app, and the order / complaint notices it sent on its own. */
export default function SalesforceNotificationsPage() {
  return <NotificationsView app="salesforce" />;
}
