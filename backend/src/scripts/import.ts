import { readFile } from 'node:fs/promises';
import path from 'node:path';

// Loads the question file exported from astra-editor (format "astra-sat") into a running SAT backend.
//
//   npm run import -- export.json --url http://localhost:4200 --key <IMPORT_API_KEY> \
//       [--media <the editor's pictures folder>] [--dry-run]
//
// --url and --key can also come from IMPORT_URL and IMPORT_API_KEY. --dry-run changes nothing on the server.

const args = process.argv.slice(2);
const flag = (name: string) => args.includes(`--${name}`);
const value = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const file = args.find((a, i) => !a.startsWith('--') && !args[i - 1]?.startsWith('--'));
const url = (value('url') ?? process.env.IMPORT_URL ?? '').replace(/\/$/, '');
const key = value('key') ?? process.env.IMPORT_API_KEY ?? '';
const mediaDir = value('media');
const dryRun = flag('dry-run');

if (!file || !url || !key) {
  console.error('Usage: npm run import -- <export.json> --url <backend url> --key <import key> [--media <folder>] [--dry-run]');
  process.exit(2);
}

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

async function main() {
  const content: Json = JSON.parse(await readFile(file!, 'utf8'));

  async function call(method: string, route: string, body: string | Uint8Array, contentType: string) {
    const res = await fetch(`${url}/api/import${route}`, { method, headers: { 'X-Import-Key': key, 'Content-Type': contentType }, body });
    const json = (await res.json().catch(() => ({}))) as Json;
    return { ok: res.ok, status: res.status, json };
  }

  // The pictures the questions use: a file name from the editor's library (web addresses need nothing)
  const pictures = [
    ...new Set<string>(
      (content.sets ?? []).flatMap((s: Json) => (s.questions ?? []).map((q: Json) => q.imageUrl).filter((u: unknown) => typeof u === 'string' && u && !/^https?:\/\//i.test(u))),
    ),
  ];
  if (!dryRun && mediaDir) {
    let sent = 0;
    for (const pic of pictures) {
      let bytes: Buffer;
      try {
        bytes = await readFile(path.join(mediaDir, pic));
      } catch {
        console.warn(`  not found in ${mediaDir}: ${pic}`);
        continue;
      }
      const r = await call('PUT', `/media?key=${encodeURIComponent(pic)}`, new Uint8Array(bytes), 'application/octet-stream');
      if (!r.ok) {
        console.error(`\nCould not upload ${pic} (${r.status}): ${r.json.error ?? 'no message'}`);
        process.exit(1);
      }
      sent++;
      process.stdout.write(`\r  uploaded ${sent} of ${pictures.length} pictures`);
    }
    if (pictures.length) console.log();
  } else if (pictures.length && !mediaDir) {
    console.warn(`  ${pictures.length} picture(s) are used but --media was not given, so they are not uploaded.`);
  }

  const r = await call('POST', `/content${dryRun ? '?dryRun=1' : ''}`, JSON.stringify(content), 'application/json');
  if (!r.ok) {
    console.error(`\nImport refused (${r.status}): ${r.json.error ?? 'no message'}`);
    process.exit(1);
  }
  const report = r.json.data;
  console.log(
    `${dryRun ? 'Checked (nothing saved)' : 'Imported'}: ${report.created} new, ${report.updated} changed, ${report.unchanged} unchanged. ` +
      `Published ${report.sets.published}, draft ${report.sets.draft}, archived ${report.sets.archived}.`,
  );
  for (const p of report.problems) console.log(`  problem: ${p}`);
  process.exit(report.problems.length ? 1 : 0);
}

void main();
