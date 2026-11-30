#!/usr/bin/env node
/**
 * cm — « code mode » pour l'assistant : les commandes lourdes (recherche,
 * typage, build, tests, mise en ligne) tournent ici, sont triées et filtrées,
 * et seul un résumé court est affiché. Objectif : économiser des tokens.
 *
 *   node tools/cm.mjs <commande> [arguments]   (sans argument : l'aide)
 *
 * Aucune dépendance : Node + ripgrep (rg) + git + curl.
 */
import { execSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const REPO = 'martial07-next/cf-formations';
const W = 150; // largeur max d'une ligne affichée
const cut = (s, n = W) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
const rel = (f) => path.relative(ROOT, path.resolve(ROOT, f));
const sh = (cmd, opts = {}) => spawnSync('bash', ['-lc', cmd], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...opts });
const out = (...l) => console.log(l.join('\n'));
const flag = (args, name, def) => {
  const i = args.indexOf(name);
  if (i < 0) return def;
  const v = args[i + 1];
  args.splice(i, 2);
  return v;
};
const has = (args, name) => {
  const i = args.indexOf(name);
  if (i < 0) return false;
  args.splice(i, 1);
  return true;
};

/** Variables factices pour compiler sans les vraies clés (jamais de secret ici). */
const BUILD_ENV = 'NEXT_PUBLIC_SUPABASE_URL=https://x.supabase.co NEXT_PUBLIC_SUPABASE_ANON_KEY=x';

const cmds = {
  /** find <regex> [glob] [--max N] [-i] : lignes trouvées, groupées par fichier, tronquées. */
  find(args) {
    const max = Number(flag(args, '--max', 40));
    const ci = has(args, '-i');
    const [re, glob] = args;
    if (!re) return out('usage : find <regex> [glob] [--max N] [-i]');
    const r = sh(`rg -n --no-heading ${ci ? '-i' : ''} ${glob ? `-g '${glob}'` : "-g '!node_modules' -g '!.next' -g '!*.lock' -g '!package-lock.json'"} -e ${JSON.stringify(re)} .`);
    const lines = (r.stdout || '').split('\n').filter(Boolean);
    const byFile = new Map();
    for (const l of lines) {
      const m = l.match(/^\.\/(.+?):(\d+):(.*)$/);
      if (!m) continue;
      if (!byFile.has(m[1])) byFile.set(m[1], []);
      byFile.get(m[1]).push(`  ${m[2]}: ${cut(m[3].trim(), W - 8)}`);
    }
    let shown = 0;
    const res = [`${lines.length} ligne(s) dans ${byFile.size} fichier(s)`];
    for (const [f, ls] of byFile) {
      if (shown >= max) break;
      res.push(`${f} (${ls.length})`);
      for (const l of ls.slice(0, Math.max(1, Math.min(6, max - shown)))) {
        res.push(l);
        shown++;
      }
      if (ls.length > 6) res.push(`  … +${ls.length - 6}`);
    }
    if (shown < lines.length) res.push(`… (limite ${max} : --max pour plus)`);
    out(...res);
  },

  /** files <regex> [glob] : seulement les fichiers qui contiennent le motif, avec le nombre. */
  files(args) {
    const [re, glob] = args;
    if (!re) return out('usage : files <regex> [glob]');
    const r = sh(`rg -c ${glob ? `-g '${glob}'` : "-g '!node_modules' -g '!.next'"} -e ${JSON.stringify(re)} . | sort -t: -k2 -nr | head -40`);
    out((r.stdout || '').trim().replace(/^\.\//gm, '') || 'aucun');
  },

  /** outline <fichier> : exports, fonctions, composants, types, avec leur ligne. */
  outline([file]) {
    if (!file) return out('usage : outline <fichier>');
    const src = fs.readFileSync(path.resolve(ROOT, file), 'utf8').split('\n');
    const res = [`${rel(file)} · ${src.length} lignes`];
    const re = /^\s*(export\s+(default\s+)?)?(async\s+)?(function\s+\w+|const\s+\w+\s*=|type\s+\w+|interface\s+\w+|class\s+\w+|enum\s+\w+)/;
    src.forEach((l, i) => {
      if (re.test(l) && !/^\s/.test(l)) res.push(`${String(i + 1).padStart(5)}  ${cut(l.trim().replace(/\s*\{\s*$/, ''), W - 8)}`);
    });
    out(...res);
  },

  /** fn <fichier> <nom> : le bloc d'une fonction / constante / type (accolades équilibrées). */
  fn([file, name]) {
    if (!file || !name) return out('usage : fn <fichier> <nom>');
    const src = fs.readFileSync(path.resolve(ROOT, file), 'utf8').split('\n');
    const start = src.findIndex((l) => new RegExp(`(function|const|let|type|interface|class)\\s+${name}\\b`).test(l));
    if (start < 0) return out(`« ${name} » introuvable dans ${rel(file)}`);
    let depth = 0;
    let seen = false;
    let end = start;
    for (let i = start; i < src.length; i++) {
      for (const c of src[i].replace(/(['"`]).*?\1/g, '')) {
        if (c === '{' || c === '(') (depth++, (seen = true));
        if (c === '}' || c === ')') depth--;
      }
      end = i;
      if (seen && depth <= 0 && /[};)]\s*$/.test(src[i])) break;
      if (i - start > 400) break;
    }
    out(...src.slice(start, end + 1).map((l, i) => `${String(start + i + 1).padStart(5)}  ${l}`));
  },

  /** lines <fichier> <début> <fin> : un extrait, lignes tronquées. */
  lines([file, a, b]) {
    if (!file) return out('usage : lines <fichier> <début> <fin>');
    const src = fs.readFileSync(path.resolve(ROOT, file), 'utf8').split('\n');
    const from = Math.max(1, Number(a) || 1);
    const to = Math.min(src.length, Number(b) || from + 40);
    out(...src.slice(from - 1, to).map((l, i) => `${String(from + i).padStart(5)}  ${cut(l, 220)}`));
  },

  /** usages <identifiant> : où il est importé / utilisé (un fichier par ligne). */
  usages([name]) {
    if (!name) return out('usage : usages <identifiant>');
    const r = sh(`rg -c -w -g '!node_modules' -g '!.next' -e ${JSON.stringify(name)} app lib components middleware.ts`);
    out((r.stdout || '').trim() || 'aucune utilisation');
  },

  /** tree [dossier] [profondeur] : arborescence compacte (sans node_modules). */
  tree([dir = '.', depth = '2']) {
    const r = sh(`find ${JSON.stringify(dir)} -maxdepth ${Number(depth)} -not -path '*/node_modules*' -not -path '*/.next*' -not -path '*/.git*' | sort | head -150`);
    out((r.stdout || '').trim());
  },

  /** check : typage TypeScript, seulement le nombre et les premières erreurs. */
  check(args) {
    const max = Number(flag(args, '--max', 15));
    sh('rm -rf .next/types');
    const r = sh('node_modules/.bin/tsc --noEmit -p . 2>&1');
    const errs = (r.stdout || '').split('\n').filter((l) => /error TS/.test(l));
    out(errs.length ? `✗ ${errs.length} erreur(s) TypeScript` : '✓ typage OK', ...errs.slice(0, max).map((l) => cut(l, 220)));
  },

  /** build : build Next.js, seulement « compilé » ou les erreurs. */
  build() {
    sh('rm -rf .next/types');
    const r = sh(`${BUILD_ENV} timeout 300 npx next build 2>&1`);
    const all = (r.stdout || '') + (r.stderr || '');
    const errs = all.split('\n').filter((l) => /rror|Failed|Type error|Module not found/.test(l) && !/Collecting|Compiled with warnings/.test(l));
    const ok = /Compiled successfully/.test(all) && !errs.length && r.status === 0;
    out(ok ? '✓ build OK' : `✗ build en échec (code ${r.status})`, ...errs.slice(0, 20).map((l) => cut(l, 220)));
  },

  /** matthias : tests de Matthias (questions → réponse attendue), seulement les échecs. */
  matthias() {
    const require = createRequire(path.join(ROOT, 'package.json'));
    const ts = require('typescript');
    const cache = {};
    const load = (p) => {
      const file = p.startsWith('@/') ? path.join(ROOT, p.slice(2) + '.ts') : p;
      if (cache[file]) return cache[file].exports;
      const js = ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: 1, target: 7, esModuleInterop: true } }).outputText;
      const m = { exports: {} };
      cache[file] = m;
      new Function('require', 'module', 'exports', js)((q) => (q.startsWith('@/') ? load(q) : require(q)), m, m.exports);
      return m.exports;
    };
    const { matthiasAnswer } = load('@/lib/matthias-match');
    const { FAQ } = load('@/lib/matthias-faq');
    const dir = path.join(ROOT, 'tools/matthias');
    let total = 0;
    let good = 0;
    const bad = [];
    for (const f of fs.readdirSync(dir).filter((x) => /^questions.*\.cjs$/.test(x)).sort()) {
      for (const [q, want] of require(path.join(dir, f))) {
        total++;
        const r = matthiasAnswer(q);
        const got = r.entry ? r.entry.id : r.smallTalk ? 'smalltalk' : 'NONE';
        const wants = (Array.isArray(want) ? want : [want]).map((w) => (w === 'NONE_OK' ? 'NONE' : w));
        if (wants.includes(got)) good++;
        else bad.push(`  ${f}: « ${q} » → ${got} (attendu ${wants.join('|')})`);
      }
    }
    out(`${bad.length ? '✗' : '✓'} Matthias ${good}/${total} · ${FAQ.length} réponses`, ...bad.slice(0, 20));
  },

  /** ask <question> : ce que Matthias répondrait (id de la réponse seulement). */
  ask(args) {
    const q = args.join(' ');
    if (!q) return out('usage : ask <question>');
    const require = createRequire(path.join(ROOT, 'package.json'));
    const ts = require('typescript');
    const cache = {};
    const load = (p) => {
      const file = p.startsWith('@/') ? path.join(ROOT, p.slice(2) + '.ts') : p;
      if (cache[file]) return cache[file].exports;
      const js = ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: 1, target: 7, esModuleInterop: true } }).outputText;
      const m = { exports: {} };
      cache[file] = m;
      new Function('require', 'module', 'exports', js)((x) => (x.startsWith('@/') ? load(x) : require(x)), m, m.exports);
      return m.exports;
    };
    const r = load('@/lib/matthias-match').matthiasAnswer(q, { bureau: true });
    out(`→ ${r.entry ? r.entry.id : r.smallTalk ? 'smalltalk' : 'aucune'}${r.related?.length ? ` · proches : ${r.related.map((x) => x.id).join(', ')}` : ''}`);
  },

  /** status : fichiers modifiés (court). */
  status() {
    const r = sh('git status --short | head -60');
    out((r.stdout || '').trim() || '✓ rien à valider');
  },

  /** diffstat : résumé des changements non validés. */
  diffstat() {
    const r = sh('git diff --stat | tail -25');
    out((r.stdout || '').trim() || 'aucun changement');
  },

  /** deploy [sha] : attend le statut Vercel du commit (une ligne). */
  deploy([sha]) {
    const commit = sha || sh('git rev-parse HEAD').stdout.trim();
    for (let i = 0; i < 40; i++) {
      const r = sh(`curl -s https://api.github.com/repos/${REPO}/commits/${commit}/statuses`);
      const m = (r.stdout || '').match(/"state":\s*"(\w+)"/);
      if (m && m[1] !== 'pending') return out(`${m[1] === 'success' ? '✓' : '✗'} déploiement ${commit.slice(0, 7)} : ${m[1]}`);
      sh('sleep 10');
    }
    out(`… déploiement ${commit.slice(0, 7)} toujours en cours`);
  },

  /**
   * ship "<message>" [--skip-build] : typage + Matthias + build, puis commit,
   * push sur main et attente du déploiement. S'arrête au premier échec.
   */
  ship(args) {
    const skipBuild = has(args, '--skip-build');
    const msg = args.join(' ').trim();
    if (!msg) return out('usage : ship "<message de commit>" [--skip-build]');
    sh('rm -rf .next/types');
    const tsc = sh('node_modules/.bin/tsc --noEmit -p . 2>&1');
    const errs = (tsc.stdout || '').split('\n').filter((l) => /error TS/.test(l));
    if (errs.length) return out(`✗ arrêt : ${errs.length} erreur(s) TypeScript`, ...errs.slice(0, 10).map((l) => cut(l, 220)));
    if (fs.existsSync(path.join(ROOT, 'tools/matthias'))) {
      const m = sh('node tools/cm.mjs matthias');
      if (/^✗/.test(m.stdout)) return out('✗ arrêt : tests Matthias', (m.stdout || '').trim());
    }
    if (!skipBuild) {
      const b = sh('node tools/cm.mjs build');
      if (!/✓/.test(b.stdout)) return out('✗ arrêt : build', (b.stdout || '').trim());
    }
    const trailer = '\n\nCo-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>\nClaude-Session: https://claude.ai/code/session_01KPVvCasRXQSqfc1Qj9Wn9R';
    fs.writeFileSync('/tmp/cm-commit-msg', msg + trailer);
    const c = sh('git add -A && git commit -q -F /tmp/cm-commit-msg 2>&1 && git push -q origin HEAD 2>&1');
    if (c.status !== 0) return out('✗ commit / push en échec', cut((c.stdout || c.stderr || '').trim(), 400));
    const sha = sh('git rev-parse --short HEAD').stdout.trim();
    out(`✓ typage · Matthias · ${skipBuild ? 'build sauté' : 'build'} · poussé ${sha}`);
    cmds.deploy([]);
  },

  help() {
    out(
      'cm — commandes (résultat court seulement) :',
      '  find <regex> [glob] [--max N] [-i]   lignes trouvées, groupées par fichier',
      '  files <regex> [glob]                  fichiers + nombre de correspondances',
      '  outline <fichier>                     fonctions / composants / types et leur ligne',
      '  fn <fichier> <nom>                    le bloc d’une fonction ou d’un type',
      '  lines <fichier> <début> <fin>         extrait numéroté',
      '  usages <identifiant>                  fichiers qui l’utilisent',
      '  tree [dossier] [profondeur]           arborescence compacte',
      '  check [--max N]                       typage TypeScript (erreurs seulement)',
      '  build                                 build Next.js (OK ou erreurs)',
      '  matthias                              tests de Matthias (échecs seulement)',
      '  ask <question>                        réponse que Matthias choisirait',
      '  status | diffstat                     état git court',
      '  deploy [sha]                          statut du déploiement Vercel',
      '  ship "<message>" [--skip-build]       vérifie tout, commit, push, déploiement'
    );
  },
};

const [, , cmd, ...rest] = process.argv;
(cmds[cmd] || cmds.help)(rest);
