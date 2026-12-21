import type { Express } from 'express';
import {
  addEtfTradeEntry,
  addEtfWatchlistItem,
  deleteEtfTradeEntry,
  fetchEtfQuotesLive,
  importEtfDipBackup,
  readEtfDipLedger,
  removeEtfWatchlistItem,
  syncBreakoutFlags,
  updateEtfDipConfig,
  updateEtfWatchlistItem,
} from './etfDipStore.ts';

function setNoStore(res: { setHeader: (name: string, value: string) => void }) {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
}

export function mountEtfDipRoutes(app: Express): void {
  // GET full persisted state + live Yahoo Finance NSE quotes
  app.get('/api/etf-dip/state', async (req, res) => {
    try {
      const forceRefresh = req.query.refresh === '1' || req.query.refresh === 'true';
      let state = readEtfDipLedger();
      const { quotes, fetchedAt } = await fetchEtfQuotesLive(
        state.watchlist.map((w) => w.ticker),
        { forceRefresh }
      );
      state = await syncBreakoutFlags(state, quotes);
      setNoStore(res);
      res.json({
        config: state.config,
        watchlist: state.watchlist,
        trades: state.trades,
        quotes,
        updatedAt: state.updatedAt,
        quotesFetchedAt: fetchedAt,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'ETF Dip Desk state load failed.';
      res.status(500).json({ error: msg });
    }
  });

  // GET live quotes refresh only
  app.get('/api/etf-dip/quotes', async (req, res) => {
    try {
      const forceRefresh = req.query.refresh !== '0';
      const state = readEtfDipLedger();
      const { quotes, fetchedAt } = await fetchEtfQuotesLive(
        state.watchlist.map((w) => w.ticker),
        { forceRefresh }
      );
      await syncBreakoutFlags(state, quotes);
      setNoStore(res);
      res.json({ ok: true, quotes, quotesFetchedAt: fetchedAt });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Live ETF quotes refresh failed.';
      res.status(502).json({ error: msg });
    }
  });

  // PUT centralized strategy config
  app.put('/api/etf-dip/config', async (req, res) => {
    try {
      const state = await updateEtfDipConfig(req.body);
      setNoStore(res);
      res.json({ ok: true, config: state.config, updatedAt: state.updatedAt });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Config save failed.';
      res.status(400).json({ error: msg });
    }
  });

  // POST add ETF to watchlist
  app.post('/api/etf-dip/watchlist', async (req, res) => {
    try {
      const state = await addEtfWatchlistItem(req.body || {});
      const { quotes, fetchedAt } = await fetchEtfQuotesLive(
        state.watchlist.map((w) => w.ticker),
        { forceRefresh: false }
      );
      setNoStore(res);
      res.json({
        ok: true,
        watchlist: state.watchlist,
        quotes,
        updatedAt: state.updatedAt,
        quotesFetchedAt: fetchedAt,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'ETF add failed.';
      res.status(400).json({ error: msg });
    }
  });

  // PUT update ETF ATH / theme / name / manualPrice fallback
  app.put('/api/etf-dip/watchlist/:ticker', async (req, res) => {
    try {
      const state = await updateEtfWatchlistItem(String(req.params.ticker || ''), req.body || {});
      setNoStore(res);
      res.json({ ok: true, watchlist: state.watchlist, updatedAt: state.updatedAt });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'ETF update failed.';
      res.status(400).json({ error: msg });
    }
  });

  // DELETE remove ETF from watchlist
  app.delete('/api/etf-dip/watchlist/:ticker', async (req, res) => {
    try {
      const state = await removeEtfWatchlistItem(String(req.params.ticker || ''));
      setNoStore(res);
      res.json({ ok: true, watchlist: state.watchlist, updatedAt: state.updatedAt });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'ETF remove failed.';
      res.status(400).json({ error: msg });
    }
  });

  // POST record BUY/SELL trade
  app.post('/api/etf-dip/trades', async (req, res) => {
    try {
      const { state, trade } = await addEtfTradeEntry(req.body || {});
      setNoStore(res);
      res.json({ ok: true, trade, trades: state.trades, updatedAt: state.updatedAt });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Trade save failed.';
      res.status(400).json({ error: msg });
    }
  });

  // DELETE remove trade entry
  app.delete('/api/etf-dip/trades/:id', async (req, res) => {
    try {
      const state = await deleteEtfTradeEntry(String(req.params.id || ''));
      setNoStore(res);
      res.json({ ok: true, trades: state.trades, updatedAt: state.updatedAt });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Trade delete failed.';
      res.status(400).json({ error: msg });
    }
  });

  // GET export full JSON backup
  app.get('/api/etf-dip/export', (_req, res) => {
    try {
      const state = readEtfDipLedger();
      setNoStore(res);
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="etf-dip-desk-backup-${new Date().toISOString().slice(0, 10)}.json"`
      );
      res.json(state);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Export failed.';
      res.status(500).json({ error: msg });
    }
  });

  // POST import full JSON backup
  app.post('/api/etf-dip/import', async (req, res) => {
    try {
      const state = await importEtfDipBackup(req.body);
      const { quotes, fetchedAt } = await fetchEtfQuotesLive(
        state.watchlist.map((w) => w.ticker),
        { forceRefresh: false }
      );
      setNoStore(res);
      res.json({
        ok: true,
        config: state.config,
        watchlist: state.watchlist,
        trades: state.trades,
        quotes,
        updatedAt: state.updatedAt,
        quotesFetchedAt: fetchedAt,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Import failed.';
      res.status(400).json({ error: msg });
    }
  });
}
