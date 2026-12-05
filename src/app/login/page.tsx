import { Star } from "lucide-react";
import { appList } from "@/lib/products/app-products";
import { LoginForm } from "./login-form";

export const dynamic = "force-dynamic";

/** The photos of our products on the Gaia app list; none if the list can't be read. */
async function productPhotos(): Promise<{ src: string; alt: string }[]> {
  try {
    const { products } = await appList("d2c");
    return products.filter((p) => p.visible && p.active && p.image).map((p) => ({ src: p.image!, alt: p.name }));
  } catch {
    return [];
  }
}

/** What customers say, from gaiadairy.com. */
const REVIEWS = [
  { name: "Rohan Sharma", city: "Raipur", text: "The taste is very authentic and rich. You can immediately tell the quality is premium." },
  { name: "Aditi Sharma", city: "Jaipur", text: "The smooth texture and authentic homemade flavour make this dahi stand out. You can feel the freshness in every spoonful." },
  { name: "Gourav Patel", city: "Bilaspur", text: "Gaia Lassi delivers the perfect blend of freshness and authentic taste. Its rich, creamy texture makes every sip truly refreshing." },
  { name: "Priya Mehta", city: "Mumbai", text: "The rich milky flavour and soft texture make these pedas truly special. Every bite feels fresh and authentic." },
];

function Review({ r }: { r: (typeof REVIEWS)[number] }) {
  return (
    <figure className="rounded-xl border border-border bg-card/90 p-4 shadow-lg shadow-primary/10 backdrop-blur-sm">
      <div className="mb-1.5 flex gap-0.5 text-primary" aria-label="5 stars">
        {Array.from({ length: 5 }, (_, i) => <Star key={i} className="h-3.5 w-3.5 fill-current" />)}
      </div>
      <blockquote className="text-[13px] leading-snug text-foreground">&ldquo;{r.text}&rdquo;</blockquote>
      <figcaption className="mt-2 text-[12px] font-semibold text-muted-foreground">{r.name} · {r.city}</figcaption>
    </figure>
  );
}

/** The same sign-in form, with our product photos laid behind it and customer reviews beside it on a wide screen. */
export default async function LoginPage() {
  const photos = await productPhotos();
  // enough tiles to fill a large screen, the range repeated
  const tiles = photos.length ? Array.from({ length: Math.max(48, photos.length) }, (_, i) => photos[i % photos.length]) : [];

  return (
    <div className="relative min-h-screen w-full overflow-hidden bg-background">
      {tiles.length ? (
        <div aria-hidden className="pointer-events-none absolute inset-0 grid grid-cols-4 content-center gap-4 p-4 opacity-25 sm:grid-cols-6 lg:grid-cols-8">
          {tiles.map((t, i) => (
            // eslint-disable-next-line @next/next/no-img-element -- stored product photos
            <img key={i} src={t.src} alt="" loading="lazy" className="aspect-square w-full object-contain" />
          ))}
        </div>
      ) : null}
      {/* soft fade so the form stays easy to read */}
      <div aria-hidden className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_center,var(--background)_0%,transparent_70%)]" />
      {/* reviews to the left and right of the form, wide screens only */}
      <div className="pointer-events-none absolute inset-0 z-20 hidden items-center justify-center gap-[440px] px-6 xl:flex">
        <div className="flex w-64 flex-col gap-5">{REVIEWS.slice(0, 2).map((r) => <Review key={r.name} r={r} />)}</div>
        <div className="flex w-64 flex-col gap-5">{REVIEWS.slice(2).map((r) => <Review key={r.name} r={r} />)}</div>
      </div>
      <LoginForm />
    </div>
  );
}
