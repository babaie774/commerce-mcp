import type { Metadata } from 'next';
import Link from 'next/link';
import { ChatPanel } from '@/components/chat-panel';
import { headerCounts } from '@/lib/page-data';
import './globals.css';

export const metadata: Metadata = {
  title: 'commerce-mcp demo store',
  description: 'A demo jewelry store where an AI agent shops over MCP and a human approves.',
};

export const dynamic = 'force-dynamic';

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const counts = await headerCounts();
  return (
    <html lang="en">
      <body className="min-h-screen">
        <header className="bg-ink text-white">
          <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-5 py-4">
            <Link href="/" className="font-serif text-xl tracking-wide">
              Demo Jewelry Store
              <span className="ml-2 align-middle font-sans text-xs text-white/60">
                agents shop, people approve
              </span>
            </Link>
            <nav className="flex gap-1 text-sm" aria-label="Main">
              <NavLink href="/">Shop</NavLink>
              <NavLink href="/cart">
                Cart{counts.cart ? <Badge>{counts.cart}</Badge> : null}
              </NavLink>
              <NavLink href="/approvals">
                Approvals{counts.pending ? <Badge gold>{counts.pending}</Badge> : null}
              </NavLink>
            </nav>
          </div>
        </header>
        <div className="mx-auto grid max-w-7xl gap-6 px-5 py-6 lg:grid-cols-[minmax(0,1fr)_380px]">
          <main>{children}</main>
          <ChatPanel />
        </div>
      </body>
    </html>
  );
}

function NavLink({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <Link
      href={href}
      className="rounded-md px-3 py-1.5 text-white/85 hover:bg-white/10 hover:text-white"
    >
      {children}
    </Link>
  );
}

function Badge({ children, gold }: { children: React.ReactNode; gold?: boolean }) {
  return (
    <span
      className={`money ml-1.5 rounded-full px-1.5 py-0.5 text-xs font-semibold ${gold ? 'bg-gold text-white' : 'bg-white/20'}`}
    >
      {children}
    </span>
  );
}
