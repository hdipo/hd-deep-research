#!/usr/bin/env node
/**
 * STANDALONE READ-ONLY FIRESTORE JSON EXPORT SCRIPT (PART 0)
 *
 * - NEVER imported by the web app or server.ts.
 * - Strictly READ-ONLY (HTTP GET only; zero writes, zero deletes).
 * - Never prints or copies secrets.
 * - Requires a valid OAuth2 access token via FIRESTORE_READONLY_TOKEN (or
 *   gcloud ADC on a user-owned GCP project). If no credentials exist in env,
 *   stops cleanly and reports why without creating fake/mock data.
 */

import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const CONFIG_PATH = path.resolve(ROOT, 'firebase-applet-config.json');
const OUT_DIR = path.resolve(ROOT, '_backup_2026-12-05', 'firestore-export');
const COLLECTIONS = ['news_intraday_calls', 'news_rejects', 'locked_system_calls'];

function readFirebaseConfig() {
  if (!fs.existsSync(CONFIG_PATH)) {
    throw new Error('firebase-applet-config.json not found.');
  }
  const raw = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf-8'));
  if (!raw?.projectId || raw.projectId === 'remixed-project-id') {
    throw new Error('Firebase project is not provisioned in firebase-applet-config.json.');
  }
  return {
    projectId: String(raw.projectId),
    databaseId: String(raw.firestoreDatabaseId || '(default)'),
  };
}

async function fetchCollectionReadOnly(projectId, databaseId, collectionName, bearerToken) {
  const docs = [];
  let pageToken = '';
  const baseUrl = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
    projectId
  )}/databases/${encodeURIComponent(databaseId)}/documents/${encodeURIComponent(collectionName)}`;

  for (let page = 0; page < 50; page++) {
    const url = pageToken
      ? `${baseUrl}?pageSize=200&pageToken=${encodeURIComponent(pageToken)}`
      : `${baseUrl}?pageSize=200`;
    const res = await fetch(url, {
      method: 'GET',
      headers: { Authorization: `Bearer ${bearerToken}` },
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) {
      throw new Error(`Firestore read failed for ${collectionName} (HTTP ${res.status}).`);
    }
    const json = await res.json();
    if (Array.isArray(json.documents)) {
      docs.push(...json.documents);
    }
    if (!json.nextPageToken) break;
    pageToken = json.nextPageToken;
  }
  return docs;
}

async function main() {
  const token = (process.env.FIRESTORE_READONLY_TOKEN || '').trim();
  const hasServiceAccountEnv = Boolean(
    process.env.GOOGLE_APPLICATION_CREDENTIALS ||
      process.env.FIREBASE_SERVICE_ACCOUNT ||
      process.env.FIREBASE_SERVICE_ACCOUNT_JSON
  );

  if (!token) {
    console.error(
      JSON.stringify({
        ok: false,
        reason: 'CREDENTIALS_NOT_FOUND',
        hasServiceAccountEnv,
        message:
          'No read-only Firestore OAuth token found in env (FIRESTORE_READONLY_TOKEN). Export paused cleanly without writing mock data.',
      })
    );
    process.exit(2);
  }

  const { projectId, databaseId } = readFirebaseConfig();
  fs.mkdirSync(OUT_DIR, { recursive: true });

  const summary = {};
  for (const col of COLLECTIONS) {
    const docs = await fetchCollectionReadOnly(projectId, databaseId, col, token);
    const outFile = path.join(OUT_DIR, `${col}.json`);
    fs.writeFileSync(
      outFile,
      JSON.stringify(
        {
          exportedAt: new Date().toISOString(),
          projectId,
          databaseId,
          collection: col,
          count: docs.length,
          documents: docs,
        },
        null,
        2
      ),
      'utf-8'
    );
    summary[col] = docs.length;
  }

  console.log(
    JSON.stringify({
      ok: true,
      exportedAt: new Date().toISOString(),
      outDir: '_backup_2026-12-05/firestore-export',
      collections: summary,
    })
  );
}

main().catch((err) => {
  console.error(
    JSON.stringify({
      ok: false,
      reason: 'EXPORT_ERROR',
      message: err instanceof Error ? err.message : 'Firestore read-only export failed.',
    })
  );
  process.exit(1);
});
