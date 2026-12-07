"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { useAuth, useCurrentUser } from "@/components/AuthProvider";
import { ChangePasswordForm } from "@/components/ChangePasswordForm";
import { ConnectionStatus } from "@/components/ConnectionStatus";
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

  return (
    <div className="flex min-h-full flex-1 flex-col md:flex-row">
      <div className="flex items-center justify-between bg-slate-900 px-4 py-3 text-white md:hidden print:hidden">
        <Link href="/" className="font-semibold">
          CP Inventory
        </Link>
        <button
          type="button"
          className="rounded border border-slate-600 px-2 py-1 text-sm"
          aria-expanded={menuOpen}
          onClick={() => setMenuOpen((open) => !open)}
        >
          Menu
        </button>
      </div>
      <aside
        className={`${menuOpen ? "block" : "hidden"} w-full shrink-0 print:hidden border-b border-slate-200 bg-slate-900 text-slate-200 md:block md:w-64 md:border-r md:border-b-0`}
      >
        <div className="hidden px-5 py-5 md:block">
          <Link href="/" className="text-lg font-semibold text-white">
            CP Inventory
          </Link>
        </div>
        <nav aria-label="Main" className="space-y-5 px-3 pb-6 md:pt-0">
          {groups.map((group) => (
            <div key={group.label}>
              <p className="px-2 pb-1 text-xs font-semibold tracking-wide text-slate-400 uppercase">{group.label}</p>
              <ul>
                {group.items.map((item) =>
                  item.comingInPhase ? (
                    <li
                      key={item.href}
                      className="flex items-center justify-between rounded px-2 py-1.5 text-sm text-slate-500"
                      title={`Coming in Phase ${item.comingInPhase}`}
                    >
                      {item.label}
                      <span className="shrink-0 pl-2 text-[10px] tracking-wide whitespace-nowrap uppercase">
                        Phase {item.comingInPhase}
                      </span>
                    </li>
                  ) : (
                    <li key={item.href}>
                      <Link
                        href={item.href}
                        onClick={() => setMenuOpen(false)}
                        aria-current={isCurrent(item.href) ? "page" : undefined}
                        className={`block rounded px-2 py-1.5 text-sm ${
                          isCurrent(item.href) ? "bg-slate-700 text-white" : "hover:bg-slate-800 hover:text-white"
                        }`}
                      >
                        {item.label}
                      </Link>
                    </li>
                  ),
                )}
              </ul>
            </div>
          ))}
        </nav>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-white px-4 py-3 print:hidden">
          <ConnectionStatus />
          <div className="flex items-center gap-3">
            <div className="text-right text-sm leading-tight">
              <div className="font-medium">{profile.displayName}</div>
              <div className="text-xs text-slate-500">{roleLabels(profile.roles).join(" · ")}</div>
            </div>
            <Button variant="secondary" onClick={() => signOut()}>
              Sign out
            </Button>
          </div>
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
