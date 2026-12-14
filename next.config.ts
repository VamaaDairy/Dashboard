import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // lean, self-contained production build for Docker / the VM
  output: "standalone",
  // the page was called GRN before it became POD; keep old bookmarks and image links working
  async redirects() {
    return [
      { source: "/grn", destination: "/pod", permanent: true },
      { source: "/api/grn/:path*", destination: "/api/pod/:path*", permanent: true },
    ];
  },
  // the home directory above this project holds an unrelated package-lock.json
  turbopack: { root: __dirname },
  // pdf.js (DMart / Reliance PO PDFs, src/lib/chain-po) loads its own worker file at run time: keep it out of the bundle
  serverExternalPackages: ["pdfjs-dist"],
  // dev server is opened by IP from other machines; without this /_next dev resources are blocked
  allowedDevOrigins: ["103.171.96.225", "16.179.107.240"],
  // the public domain reaches the app through a proxy that forwards host as localhost:3001,
  // which Next otherwise rejects as a cross-origin Server Action
  // bodySizeLimit: shop banner posters (up to 3 MB) and product photos are uploaded through a Server Action
  experimental: { serverActions: { allowedOrigins: ["production.vamadairy.in", "localhost:3001", "16.179.107.240", "16.179.107.240:3001"], bodySizeLimit: "10mb" } },
};

export default nextConfig;
