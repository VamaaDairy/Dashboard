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

/** The same sign-in form, with our product photos laid behind it. */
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
      <LoginForm />
    </div>
  );
}
