import { redirect } from "next/navigation";
import { checkGalleryDl } from "@/app/actions";
import { WelcomeForm } from "@/components/welcome-form";
import { inDesktopShell } from "@/server/desktop-shell";
import { isConfigured, getSettings } from "@/server/store";

export const dynamic = "force-dynamic";

export default async function WelcomePage() {
  if (await isConfigured()) redirect("/");
  const [settings, check, desktop] = await Promise.all([getSettings(), checkGalleryDl(), inDesktopShell()]);

  return (
    <main className="flex min-h-screen items-center justify-center px-5 py-12">
      <WelcomeForm
        desktop={desktop}
        defaultMediaRoot={settings.mediaRoot}
        defaultBrowser={settings.cookies.browser}
        galleryDl={check.ok ? { ok: true, version: check.data.version } : { ok: false, error: check.error }}
      />
    </main>
  );
}
