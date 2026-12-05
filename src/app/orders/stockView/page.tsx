import { redirect } from "next/navigation";

/** The old ERP stock view: stock is now our own batch-wise stock. */
export default function Page() {
  redirect("/daily/stock");
}
