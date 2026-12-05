import { LoginForm } from "./login-form";

/** gaiadairy.com's own pictures: its main banner, the white logo and the drawing of the farm house and cows. */
const SITE = "https://gaiadairy.com/cdn/shop/files";
const BANNER = `${SITE}/ChatGPT_Image_Jun_24_2026_03_26_53_PM.png?v=1782295344&width=2000`;
const LOGO_WHITE = `${SITE}/Group_1_17.png?v=1779043286&width=400`;
const FARM_DRAWING = `${SITE}/Group_1_19.png?v=1779101965&width=1100`;

/** The links at the bottom of gaiadairy.com. */
const LINKS: [string, string][] = [
  ["Download Our App", "https://gaiadairy.com/pages/download-gaia-fresh-app"],
  ["FAQs", "https://gaiadairy.com/pages/faqs"],
  ["Terms and Conditions", "https://gaiadairy.com/pages/terms-conditions"],
  ["Privacy Policy", "https://gaiadairy.com/pages/privacy-policy"],
  ["Contact Us", "https://gaiadairy.com/pages/contact"],
  ["Track Order", "https://gaiadairy.com/policies/contact-information"],
  ["Corporate Information", "https://gaiadairy.com/pages/corporate-information"],
  ["Refund and Cancellation", "https://gaiadairy.com/policies/refund-policy"],
  ["Manufacturing Unit", "https://gaiadairy.com/pages/manufacturing-unit"],
];
const SOCIAL: [string, string][] = [
  ["Facebook", "https://www.facebook.com/gaia.dairy"],
  ["Instagram", "https://www.instagram.com/gaiadairy_/"],
  ["YouTube", "https://www.youtube.com/@Gaiafresh"],
  ["LinkedIn", "https://www.linkedin.com/company/gaiadairy/"],
];

/** The same sign-in form on gaiadairy.com's banner, with the site's bottom section under it. */
export default function LoginPage() {
  const out = { target: "_blank", rel: "noopener noreferrer" } as const;
  return (
    <div className="flex min-h-screen w-full flex-col bg-background">
      <section className="relative bg-cover bg-center" style={{ backgroundImage: `url("${BANNER}")` }}>
        <LoginForm />
      </section>

      <footer className="bg-primary text-primary-foreground">
        <div className="mx-auto grid max-w-6xl items-center gap-8 px-6 py-10 md:grid-cols-[1fr_1fr_1.3fr]">
          <div className="space-y-4">
            {/* eslint-disable-next-line @next/next/no-img-element -- gaiadairy.com's logo */}
            <img src={LOGO_WHITE} alt="Gaia" className="h-auto w-36" />
            <div className="flex flex-wrap gap-x-4 gap-y-1 text-[13px]">
              {SOCIAL.map(([label, href]) => <a key={label} href={href} {...out} className="opacity-90 hover:underline hover:opacity-100">{label}</a>)}
            </div>
          </div>
          <nav className="flex flex-col gap-1.5 text-[14px] font-medium">
            {LINKS.map(([label, href]) => <a key={label} href={href} {...out} className="w-fit opacity-90 hover:underline hover:opacity-100">{label}</a>)}
          </nav>
          {/* eslint-disable-next-line @next/next/no-img-element -- gaiadairy.com's drawing */}
          <img src={FARM_DRAWING} alt="" aria-hidden className="h-auto w-full max-w-md justify-self-end" />
        </div>
        <div className="border-t border-primary-foreground/20">
          <div className="mx-auto max-w-6xl px-6 py-3 text-[12px] opacity-80">
            © 2026, <a href="https://gaiadairy.com/" {...out} className="hover:underline">Gaia Fresh</a>
          </div>
        </div>
      </footer>
    </div>
  );
}
