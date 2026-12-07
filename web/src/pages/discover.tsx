// Discover: the "Recommended for you" strip. Join a place, see the trade, pick the mix, hide cards, get the code.
import * as React from 'react';
import { IconCode, IconRefresh, IconCards, IconSparkles } from '@tabler/icons-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Switch } from '@/components/ui/switch';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Page, PageHeader, Section, GhostRows } from '@/components/page';
import { api, num, pct, when } from '@/lib/api';
import { Code } from './events';
import { KIND } from './publisher';
import { toast } from 'sonner';

const MIXES: Record<string, string> = {
  '2,2,2': 'Balanced: 2 yours, 2 traded, 2 sponsored',
  '3,3,0': 'No sponsored cards: 3 yours, 3 traded',
  '2,4,0': 'Grow faster: 2 yours, 4 traded',
  '4,2,0': 'Mostly yours: 4 yours, 2 traded',
  '6,0,0': 'Only my own pages',
};

export function Discover() {
  const [places, setPlaces] = React.useState<any[] | null>(null);
  const [code, setCode] = React.useState<any[] | null>(null);
  const [cards, setCards] = React.useState<{ place: any; list: any[] } | null>(null);
  const [feeds, setFeeds] = React.useState<Record<string, string>>({});
  const [busy, setBusy] = React.useState('');
  const load = React.useCallback(() => api('/v1/discover/places').then((r) => setPlaces(r.places.filter((p: any) => p.kind !== 'creator'))).catch(() => setPlaces([])), []);
  React.useEffect(() => { load(); }, [load]);
  const act = async (key: string, fn: () => Promise<any>, ok?: string) => {
    setBusy(key);
    try { const r = await fn(); if (ok) toast.success(ok); await load(); return r; } catch (e: any) { toast.error(e.message); } finally { setBusy(''); }
  };
  const join = (p: any) => act(`j${p.id}`, async () => {
    const r = await api('/v1/discover/join', { property_id: p.id, ...(feeds[p.id] ? { feed: feeds[p.id] } : {}) });
    setCode(r.snippets);
    toast.success(r.crawl.pages ? `Joined. ${num(r.crawl.pages)} pages found.` : `Joined, but no pages were found yet. ${r.crawl.note ?? ''}`);
  });
  const patch = (p: any, body: any, ok?: string) => act(`p${p.id}`, () => api(`/v1/discover/places/${p.id}`, body, 'PATCH'), ok);
  const showCards = async (p: any) => { try { setCards({ place: p, list: (await api(`/v1/discover/places/${p.id}/cards`)).cards }); } catch (e: any) { toast.error(e.message); } };
  const toggleCard = async (c: any) => {
    const status = c.status === 'hidden' ? 'active' : 'hidden';
    try { await api(`/v1/discover/cards/${c.id}`, { status }, 'PATCH'); setCards((x) => x && { ...x, list: x.list.map((y) => (y.id === c.id ? { ...y, status } : y)) }); } catch (e: any) { toast.error(e.message); }
  };
  return (
    <Page>
      <PageHeader title="Discover">
        <p className="mt-1 max-w-3xl text-sm text-muted-foreground">A “Recommended for you” strip for your pages, newsletter or game. It keeps readers with more of your own pages, trades readers with other places on the same topics (show two of theirs, get one of yours shown), and can carry sponsored cards that pay you 70%. Cards are picked by what the page is about, never by who is reading.</p>
      </PageHeader>
      {!places ? <GhostRows /> : !places.length ? (
        <div className="rounded-xl border bg-card px-6 py-12 text-center"><IconSparkles className="mx-auto size-6 text-brand" /><p className="mt-2 font-medium">Add a place first</p><p className="mt-1 text-sm text-muted-foreground">Discover runs on a website, newsletter, app or game you added under Places.</p></div>
      ) : <div className="grid gap-5">{places.map((p) => (
        <Section key={p.id} title={<span className="flex flex-wrap items-center gap-2">{p.name}<Badge variant="outline" className="font-normal">{KIND[p.kind]}</Badge>{p.slot && <Badge variant="outline" className="border-brand/40 bg-brand-soft font-normal text-brand">On Discover</Badge>}</span>}
          description={p.slot ? [p.crawled ? `Pages read ${when(p.crawled)}` : 'Pages not read yet', p.crawl_note].filter(Boolean).join(' · ') : p.url || 'Add the place\'s web address under Places'}
          action={p.slot ? <div className="flex flex-wrap gap-2">
            <Button variant="outline" size="sm" disabled={!!busy} onClick={() => act(`c${p.id}`, () => api(`/v1/discover/places/${p.id}/crawl`, {}), 'Pages read again')}><IconRefresh />Read pages now</Button>
            <Button variant="outline" size="sm" onClick={() => showCards(p)}><IconCards />Cards</Button>
            <Button size="sm" onClick={async () => { try { setCode((await api(`/v1/slots/${p.slot.id}/snippets`)).snippets); } catch (e: any) { toast.error(e.message); } }}><IconCode />Get the code</Button>
          </div> : null}>
          {p.slot ? <div className="grid gap-5">
            <dl className="grid grid-cols-2 gap-x-6 gap-y-3 sm:grid-cols-3 lg:grid-cols-6">
              {[['Cards', `${num(p.active)} of ${num(p.cards)}`], ['Trade credit', num(p.trade.credits)], ['Readers you sent', num(p.trade.sent)], ['Readers you got', num(p.trade.got)],
                ['Strip views, 30 days', num(p.last30.views)], ['Click rate', pct(p.last30.clicks, p.last30.views)]].map(([l, v]) => (
                <div key={l}><dt className="text-[11px] font-medium tracking-wide text-muted-foreground uppercase">{l}</dt><dd className="mt-0.5 text-lg font-semibold tabular">{v}</dd></div>))}
            </dl>
            <div className="grid gap-4 md:grid-cols-[minmax(0,1fr)_auto_auto] md:items-end">
              <div className="grid gap-1.5"><Label>Card mix</Label>
                <Select value={MIXES[p.slot.mix] ? p.slot.mix : '2,2,2'} onValueChange={(v) => patch(p, { mix: v }, 'Mix saved')}>
                  <SelectTrigger className="w-full" aria-label="Card mix"><SelectValue /></SelectTrigger>
                  <SelectContent>{Object.entries(MIXES).map(([k, v]) => <SelectItem key={k} value={k}>{v}</SelectItem>)}</SelectContent>
                </Select></div>
              <Label className="flex items-center gap-2 font-normal"><Switch checked={!!p.joined} onCheckedChange={(v) => patch(p, { trade: v })} />Trade readers</Label>
              <Label className="flex items-center gap-2 font-normal"><Switch checked={!!p.slot.network} onCheckedChange={(v) => patch(p, { sponsored: v })} />Sponsored cards</Label>
            </div>
          </div> : <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
            <div className="grid gap-1.5"><Label htmlFor={`f-${p.id}`}>Page list <span className="font-normal text-muted-foreground">(optional: we look for llms.txt and sitemap.xml)</span></Label>
              <Input id={`f-${p.id}`} value={feeds[p.id] ?? ''} onChange={(e) => setFeeds({ ...feeds, [p.id]: e.target.value })} placeholder="https://yoursite.com/sitemap.xml" /></div>
            <Button disabled={!!busy || !p.url && !feeds[p.id]} onClick={() => join(p)}>{busy === `j${p.id}` ? 'Reading your pages…' : 'Join Discover'}</Button>
          </div>}
        </Section>))}</div>}
      <Dialog open={!!code} onOpenChange={(o) => !o && setCode(null)}>
        <DialogContent className="max-h-[92svh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader><DialogTitle>Put the strip on your place</DialogTitle><DialogDescription>Paste it under your content. It loads only when a reader scrolls near it.</DialogDescription></DialogHeader>
          <div className="grid gap-5">{code?.map((x) => <div key={x.where} className="grid gap-2"><p className="font-medium">{x.where}</p><p className="text-sm text-muted-foreground">{x.how}</p><Code code={x.code} /></div>)}</div>
        </DialogContent>
      </Dialog>
      <Dialog open={!!cards} onOpenChange={(o) => !o && setCards(null)}>
        <DialogContent className="max-h-[92svh] overflow-y-auto sm:max-w-3xl">
          <DialogHeader><DialogTitle>Cards from {cards?.place.name}</DialogTitle><DialogDescription>Every page we found. Hide any you don’t want shown, here or on other places. Views and clicks are the last 30 days.</DialogDescription></DialogHeader>
          <ul className="-mx-2 divide-y">{cards?.list.map((c) => (
            <li key={c.id} className="flex items-center gap-3 px-2 py-2.5">
              <div className="size-12 flex-none overflow-hidden rounded-md bg-muted">{c.image && <img src={c.image} alt="" className="size-full object-cover" loading="lazy" />}</div>
              <div className="min-w-0 flex-1"><a href={c.url} target="_blank" rel="noopener" className="block truncate text-sm font-medium hover:underline">{c.title || c.url}</a>
                <p className="truncate text-xs text-muted-foreground">{num(c.views)} views · {num(c.clicks)} clicks{c.status !== 'active' ? ` · ${c.status === 'pending' ? 'waiting for a title' : c.status}` : ''}</p></div>
              {['active', 'hidden'].includes(c.status) && <Button variant="ghost" size="sm" onClick={() => toggleCard(c)}>{c.status === 'hidden' ? 'Show' : 'Hide'}</Button>}
            </li>))}</ul>
        </DialogContent>
      </Dialog>
    </Page>
  );
}
