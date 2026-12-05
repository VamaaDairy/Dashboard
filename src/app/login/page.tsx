/* eslint-disable @next/next/no-img-element -- every picture here is gaiadairy.com's own, served from its CDN */
import type { ReactNode } from "react";
import { LoginForm } from "./login-form";

/** gaiadairy.com's own pictures, as its home page uses them. */
const SITE = "https://gaiadairy.com/cdn/shop/files";
const img = (file: string, width: number) => `${SITE}/${file}&width=${width}`;

const BANNER = img("ChatGPT_Image_Jun_24_2026_03_26_53_PM.png?v=1782295344", 2000);
/** the navy brush stroke the site puts above and below its badge band */
const BRUSH = img("Mask_group_12.png?v=1779097250", 2500);
const BADGES = ["Group_4.png?v=1778784956", "Group_5.png?v=1778784956", "Group_3.png?v=1778784956", "Group_2_1.png?v=1778784956"];
const VAN_FARM = img("Group_2147209817.png?v=1779272408", 2000);
const FIELD = img("ChatGPT_Image_Jun_5_2026_08_25_35_AM_1.png?v=1780628435", 2000);
const COW_DRAWING = img("Gemini_Generated_Image_8qsrl08qsrl08qsr-Photoroom-removebg-preview.png?v=1779183967", 400);
const LOGO_WHITE = img("Group_1_17.png?v=1779043286", 400);
const FARM_DRAWING = img("Group_1_19.png?v=1779101965", 1100);

/** The site's products, with its own names. */
const PRODUCTS: [string, string][] = [
  ["Gaia Toned Milk", "tonedmilk_6dcaf622-5b0e-4638-91eb-50579b93a83b.png?v=1781693632"],
  ["Cow Milk", "cowmilk.png?v=1781692528"],
  ["Gaia Malai Paneer", "panner_7958b697-ae9d-4d0a-ace7-147217eccd26.png?v=1781692880"],
  ["Gaia Dahi Cup", "dahicup_89d150cb-9e05-4bb8-922e-d306ce2c45cc.png?v=1781693452"],
  ["Gaia Dahi Pouch", "dahi_pouch.png?v=1781693191"],
  ["Gaia Kadhi Dahi", "dahikadi_f4f776d0-b128-438a-a003-26764e44703f.png?v=1781693087"],
  ["Gaia Lassi", "lassi_888d56c0-604c-4a00-a1d5-55e096d51fd6.png?v=1781693520"],
  ["Gaia Mango Lassi", "mangolassi_242cdeba-d80f-414a-acb8-5e1cb14fbc5b.png?v=1781693019"],
  ["Gaia Masala Chaas", "chhach_1578af8a-4535-49b5-ab7e-4e4d8f80e6af.png?v=1781692945"],
  ["Gaia Shahi Rabdi", "rabdi_5fbbc40f-0a6f-4a35-bd2f-6e7c872e1168.png?v=1781693294"],
  ["Gaia Milk Peda", "peda_cefc491d-5657-4fef-9588-0753fc2857c0.png?v=1781693380"],
  ["Kesar Peda", "kesarpeda_1321af47-831b-44df-93c1-584b43034c3f.png?v=1781692318"],
  ["Shrikhand", "shrikhand_ff561185-9588-4636-a27a-9e3943341ad0.png?v=1781692758"],
  ["Mishti Doi", "mishtidahi_05cf68c0-b14d-4d89-86c5-12f8da5d5e17.png?v=1781692669"],
  ["Pure Cow Ghee", "c03_5080556f-32d3-4728-b0b2-9bf325abb81c.png?v=1781435046"],
  ["Premium Desi Ghee Jar", "ghee_jar_c6e58b05-faa4-40cb-a3cf-d5d44ca3818a.png?v=1782501892"],
];

/** The site's "The Purity You Can See" pictures. */
const PURITY = [1, 5, 3, 2, 4].map((n) => img(`use_these_image_and_create_202606130135_${n}.png?v=${n === 1 ? 1781301018 : 1781301017}`, 600));

/** "Why Families Choose Gaia", the site's drawings and words. */
const WHY: [string, string, string][] = [
  ["Vector_6.svg?v=1779028814", "Sourced Fresh Daily", "Milk reaches our plant within hours of milking"],
  ["Mask_group.png?v=1779237251", "32 quality checks", "Every batch tested for purity and safety"],
  ["Group_2147209816.svg?v=1779236754", "Free home delivery", "In Raipur on orders above ₹300"],
  ["Group_2147209815.svg?v=1779236753", "100% natural", "No preservatives. No adulteration."],
];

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

const out = { target: "_blank", rel: "noopener noreferrer" } as const;
const Brush = ({ flip }: { flip?: boolean }) => (
  <div aria-hidden className={`h-6 w-full bg-cover bg-center ${flip ? "rotate-180" : ""}`} style={{ backgroundImage: `url("${BRUSH}")` }} />
);
const Heading = ({ children }: { children: ReactNode }) => (
  <h2 className="text-center text-2xl font-bold text-primary md:text-3xl">{children}</h2>
);

/** The same sign-in form on gaiadairy.com's banner, then the site's own sections under it. */
export default function LoginPage() {
  return (
    <div className="flex min-h-screen w-full flex-col bg-background">
      <section className="relative bg-cover bg-center" style={{ backgroundImage: `url("${BANNER}")` }}>
        <LoginForm />
      </section>

      {/* the site's badge band: navy between two brush strokes */}
      <section aria-hidden>
        <Brush flip />
        <div className="flex flex-wrap items-center justify-center gap-x-16 gap-y-6 bg-primary px-6 py-6">
          {BADGES.map((b) => <img key={b} src={img(b, 200)} alt="" className="h-16 w-auto md:h-20" />)}
        </div>
        <Brush />
      </section>

      <section className="mx-auto w-full max-w-6xl px-6 py-12">
        <Heading>From Morning Chai To Evening Dessert</Heading>
        <div className="mt-8 grid grid-cols-2 gap-4 sm:grid-cols-4 lg:grid-cols-8">
          {PRODUCTS.map(([name, file]) => (
            <figure key={file} className="flex flex-col items-center gap-2 text-center">
              <img src={img(file, 300)} alt={name} loading="lazy" className="aspect-square w-full rounded-xl bg-muted object-contain p-2" />
              <figcaption className="text-[12px] font-medium leading-tight text-primary">{name}</figcaption>
            </figure>
          ))}
        </div>
      </section>

      <img src={VAN_FARM} alt="" aria-hidden loading="lazy" className="h-auto w-full" />

      <section className="mx-auto w-full max-w-6xl px-6 py-12">
        <Heading>The Purity You Can See. The Taste You&apos;ll Never Forget.</Heading>
        <div className="mt-8 grid grid-cols-2 gap-4 md:grid-cols-5">
          {PURITY.map((src) => <img key={src} src={src} alt="" aria-hidden loading="lazy" className="aspect-[6/5] w-full rounded-xl object-cover" />)}
        </div>
      </section>

      <section className="mx-auto w-full max-w-5xl px-6 pb-12">
        <Heading>Why Families Choose Gaia</Heading>
        <div className="mt-8 grid grid-cols-2 gap-8 md:grid-cols-4">
          {WHY.map(([file, title, line]) => (
            <div key={title} className="flex flex-col items-center gap-2 text-center text-primary">
              <img src={img(file, 200)} alt="" aria-hidden loading="lazy" className="h-16 w-auto" />
              <div className="text-sm font-bold">{title}</div>
              <div className="text-[13px] opacity-80">{line}</div>
            </div>
          ))}
        </div>
      </section>

      <section className="relative" aria-hidden>
        <img src={FIELD} alt="" loading="lazy" className="h-72 w-full object-cover md:h-96" />
        <img src={COW_DRAWING} alt="" loading="lazy" className="absolute right-6 top-6 h-28 w-auto md:h-36" />
      </section>

      <footer className="bg-primary text-primary-foreground">
        <div className="mx-auto grid max-w-6xl items-center gap-8 px-6 py-10 md:grid-cols-[1fr_1fr_1.3fr]">
          <div className="space-y-4">
            <img src={LOGO_WHITE} alt="Gaia" className="h-auto w-36" />
            <div className="flex flex-wrap gap-x-4 gap-y-1 text-[13px]">
              {SOCIAL.map(([label, href]) => <a key={label} href={href} {...out} className="opacity-90 hover:underline hover:opacity-100">{label}</a>)}
            </div>
          </div>
          <nav className="flex flex-col gap-1.5 text-[14px] font-medium">
            {LINKS.map(([label, href]) => <a key={label} href={href} {...out} className="w-fit opacity-90 hover:underline hover:opacity-100">{label}</a>)}
          </nav>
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
