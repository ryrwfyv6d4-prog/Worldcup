// Fix the January prices.
//
// Works out every club's league position from games before 1 January 2027 and
// writes it into MIDSEASON_RANKS in src/data/england2027.js. Run once, after
// the last game of December and before the first of January, then commit.
// Refuses while anything is missing, or to change a list already written.
import { readFileSync, writeFileSync } from 'node:fs';
import { loadSeason } from '../src/utils/fixturesCore.js';
import { ranksFromResults, januaryPricesFinal, RECALIBRATION } from '../src/utils/odds.js';

const FILE = new URL('../src/data/england2027.js', import.meta.url);
const stop = (m) => { console.log(`Not frozen: ${m}`); process.exit(1); };

if (januaryPricesFinal()) stop('there is already a list in england2027.js');
const { fixtures, failed } = await loadSeason();
if (failed.length) stop(`no answer from ${failed.join(', ')}`);
const open = fixtures.filter((f) => f.status !== 'FINISHED' && f.utcDate && Date.parse(f.utcDate) < RECALIBRATION);
const skip = process.argv.includes('--allow-postponed');
if (open.length && !skip) {
  stop(`${open.length} December match(es) without a result:\n${open.slice(0, 30).map((f) => `  ${f.utcDate} ${f.homeTeam.name} v ${f.awayTeam.name}`).join('\n')}`);
}
const ranks = ranksFromResults(fixtures);
if (!ranks || Object.keys(ranks).length !== 44) stop('expected 44 clubs');

const src = readFileSync(FILE, 'utf8');
const line = 'export const MIDSEASON_RANKS = null;';
if (!src.includes(line)) stop('could not find the place to write it');
const list = Object.entries(ranks).map(([n, r]) => `  ${JSON.stringify(n)}: ${r},`).join('\n');
writeFileSync(FILE, src.replace(line, `export const MIDSEASON_RANKS = {\n${list}\n};`));
console.log(`Frozen from ${fixtures.filter((f) => f.status === 'FINISHED').length} results.\n${list}`);
