"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { useAuth, useCurrentUser } from "@/components/AuthProvider";
import { ChangePasswordForm } from "@/components/ChangePasswordForm";
import { ConnectionStatus } from "@/components/ConnectionStatus";
import { Avatar } from "@/components/shell/Avatar";
import { APP_NAME, APP_TAGLINE, BigBenLogo } from "@/components/shell/Brand";
import { Clock } from "@/components/shell/Clock";
import { Icon } from "@/components/shell/icons";
import { Alert, Button, Spinner } from "@/components/ui";
import { navigationFor } from "@/lib/navigation";
import { roleLabels } from "@/lib/roles";
import { usingLocalSupabase } from "@/lib/supabase";
import { setupNeeded } from "@/lib/users";
import { startOutbox } from "@/lib/data/outbox";

/** Everything inside (app) requires an active, signed-in user. */
export default function SignedInLayout({ children }: { children: ReactNode }) {
  const { state, signOut } = useAuth();
  const router = useRouter();

  useEffect(() => {
    if (state.status === "signedOut") router.replace("/login/");
  }, [state.status, router]);

  if (state.status === "loading" || state.status === "signedOut") {
    return (
      <div className="flex flex-1 items-center justify-center">
        <Spinner />
      </div>
    );
  }

  if (state.status === "noProfile") return <NoProfile onSignOut={signOut} />;

  if (state.status === "inactive") {
    return (
      <Notice title="Account deactivated" onSignOut={signOut}>
        Your account has been deactivated. Contact your administrator if you think this is a mistake.
      </Notice>
    );
  }

  if (state.profile.mustChangePassword) return <ChangePasswordForm />;

  return <AppShell>{children}</AppShell>;
}

function NoProfile({ onSignOut }: { onSignOut: () => Promise<void> }) {
  const router = useRouter();
  const [checked, setChecked] = useState(false);

  // Before first-run setup there is no admin yet: send the user to the setup page.
  useEffect(() => {
    setupNeeded()
      .then((needed) => {
        if (needed) router.replace("/setup/");
        else setChecked(true);
      })
      .catch(() => setChecked(true));
  }, [router]);

  if (!checked) {
    return (
      <div className="flex flex-1 items-center justify-center">
        <Spinner />
      </div>
    );
  }
  return (
    <Notice title="Account not set up" onSignOut={onSignOut}>
      You can sign in, but your account has no user record yet. Ask an administrator to add you in Users.
    </Notice>
  );
}

function Notice({
  title,
  children,
  onSignOut,
}: {
  title: string;
  children: ReactNode;
  onSignOut: () => Promise<void>;
}) {
  return (
    <main className="flex flex-1 items-center justify-center px-4">
      <div className="w-full max-w-sm space-y-4 rounded-lg border border-slate-200 bg-white p-6">
        <h1 className="text-lg font-semibold">{title}</h1>
        <Alert tone="warning">{children}</Alert>
        <Button variant="secondary" onClick={() => onSignOut()}>
          Sign out
        </Button>
      </div>
    </main>
  );
}

function AppShell({ children }: { children: ReactNode }) {
  const { signOut } = useAuth();
  const { profile, can } = useCurrentUser();
  const pathname = usePathname();
  const [menuOpen, setMenuOpen] = useState(false);
  // Send entries typed offline (also ones from an earlier visit) as soon as possible.
  useEffect(() => startOutbox(), []);
  const groups = navigationFor(can);
  const normalize = (path: string) => path.replace(/\/+$/, "") || "/";
  const isCurrent = (href: string) => {
    const current = normalize(pathname);
    const target = normalize(href);
    return target === "/" ? current === "/" : current === target || current.startsWith(`${target}/`);
  };
  const position = profile.position || roleLabels(profile.roles).join(" · ");

  return (
    <div className="flex min-h-full flex-1 flex-col md:flex-row">
      <div className="flex items-center justify-between bg-brand-900 px-4 py-2 text-white md:hidden print:hidden">
        <Link href="/" className="flex items-center gap-2">
          <span className="rounded-md bg-white px-1.5 py-1">
            <BigBenLogo className="h-6 w-auto" />
          </span>
          <span className="font-semibold">{APP_NAME}</span>
        </Link>
        <button
          type="button"
          className="rounded-md border border-white/30 p-1.5"
          aria-label="Menu"
          aria-expanded={menuOpen}
          onClick={() => setMenuOpen((open) => !open)}
        >
          <Icon name="menu" />
        </button>
      </div>
      <aside
        className={`${menuOpen ? "flex" : "hidden"} w-full shrink-0 flex-col bg-brand-900 text-brand-50 md:sticky md:top-0 md:flex md:h-screen md:w-64 print:hidden`}
      >
        <Link
          href="/"
          className="mx-3 mt-4 mb-2 hidden flex-col items-center rounded-xl bg-white px-3 py-3 text-center md:flex"
        >
          <BigBenLogo className="h-11 w-auto" />
          <span className="mt-1 text-base font-extrabold tracking-wide text-brand-900">{APP_NAME}</span>
          <span className="text-[10px] leading-tight font-medium tracking-wide text-slate-500 uppercase">
            {APP_TAGLINE}
          </span>
        </Link>
        <nav aria-label="Main" className="flex-1 space-y-4 overflow-y-auto px-3 py-3">
          {groups.map((group) => (
            <div key={group.label}>
              <p className="px-3 pb-1 text-[11px] font-semibold tracking-wider text-brand-200/60 uppercase">
                {group.label}
              </p>
              <ul className="space-y-0.5">
                {group.items.map((item) => {
                  const current = isCurrent(item.href);
                  return (
                    <li key={item.href}>
                      <Link
                        href={item.href}
                        onClick={() => setMenuOpen(false)}
                        aria-current={current ? "page" : undefined}
                        className={`flex items-center gap-3 rounded-lg px-3 py-2 text-sm ${
                          current
                            ? "bg-amber-500 font-semibold text-slate-900"
                            : "text-brand-50/90 hover:bg-white/10 hover:text-white"
                        }`}
                      >
                        <Icon name={item.icon} className="h-[18px] w-[18px] shrink-0" />
                        {item.label}
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </nav>
        <div className="border-t border-white/10 p-3">
          <div className="flex items-center gap-3 rounded-lg bg-white/5 px-3 py-2.5">
            <Avatar name={profile.displayName} size="sm" />
            <div className="min-w-0 flex-1 leading-tight">
              <div className="truncate text-sm font-semibold text-white">{profile.displayName}</div>
              <div className="truncate text-xs text-brand-100/70" title={position}>
                {position}
              </div>
            </div>
            <button
              type="button"
              onClick={() => signOut()}
              className="rounded-md p-1.5 text-brand-100/80 hover:bg-white/10 hover:text-white"
              title="Sign out"
              aria-label="Sign out"
            >
              <Icon name="logout" className="h-[18px] w-[18px]" />
            </button>
          </div>
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-white px-4 py-2.5 print:hidden">
          <ConnectionStatus />
          <Clock />
        </header>
        <LocalDatabaseWarning />
        <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-6">{children}</main>
      </div>
    </div>
  );
}

/** Safety net: a live (non-localhost) site built against the local test database would lose data. */
function LocalDatabaseWarning() {
  const [onLiveHost] = useState(
    () => typeof window !== "undefined" && !["localhost", "127.0.0.1"].includes(window.location.hostname),
  );
  if (!usingLocalSupabase || !onLiveHost) return null;
  return (
    <div role="alert" className="bg-red-700 px-4 py-2 text-center text-sm font-semibold text-white">
      This copy of the app is connected to a local TEST database, not the real one. Do not enter real data. (Rebuild
      with the real NEXT_PUBLIC_SUPABASE_URL.)
    </div>
  );
}
