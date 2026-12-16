import { getRequestConfig } from "next-intl/server";
import { cookies } from "next/headers";
import { resolveSystemLocale } from "../lib/locales";
export default getRequestConfig(async () => {
  const locale = resolveSystemLocale((await cookies()).get("locale")?.value);
  return {
    locale,
    timeZone: "Europe/Rome",
    messages: (await import(`../messages/${locale}.json`)).default,
  };
});
