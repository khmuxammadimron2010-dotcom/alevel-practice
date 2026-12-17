// The school logo, in the right colours for the theme. Pure markup (no JavaScript, no data): the official logo comes as TWO
// finished picture files, so nothing is recoloured in the browser:
//   - public/dis-logo.png        violet version, shown in LIGHT mode (also the favicon source)
//   - public/dis-logo-white.png  the white version, shown in DARK mode
// Both <img> are in the page; CSS (app/globals.css, ".logo-for-light" / ".logo-for-dark") shows the one that matches
// <html data-theme>, which the tiny script in <head> sets before the page paints, so there is no flash.
// A logo uploaded on /admin/personalize is ONE picture used in both themes (its own look), so it is a single <img>.
import { DARK_LOGO_URL, siteLogoUrl, type SiteSettings } from "@/lib/site-settings";

export function SchoolMark({
  site,
  width,
  height,
  className,
}: {
  site: Pick<SiteSettings, "logoImageId">;
  width: number;
  height: number;
  className?: string;
}) {
  const cls = (extra: string) => [className, extra].filter(Boolean).join(" ");
  if (site.logoImageId) {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img src={siteLogoUrl(site as SiteSettings)} alt="" width={width} height={height} className={className} />
    );
  }
  return (
    <>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={siteLogoUrl(site as SiteSettings)} alt="" width={width} height={height} className={cls("logo-official logo-for-light")} />
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={DARK_LOGO_URL} alt="" width={width} height={height} className={cls("logo-official logo-for-dark")} />
    </>
  );
}
