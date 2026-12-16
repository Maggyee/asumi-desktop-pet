import type {
  CharacterId,
  CharacterPack,
  CharacterPackCopy,
  CharacterPropSpec,
  PackLocale,
  PropAttachAnchor,
} from '../characters/types.ts';
import {
  buildRepoBaseUrls,
  parseAccessoriesManifest,
  parseGitHubRepoSpec,
  type ParsedGitHubRepo,
  type RepoAccessoryItem,
} from '../accessories/githubAccessoryRepo.ts';
import {
  PACKAGE_LIMITS,
  PLUGIN_PERMISSION_SET,
  isAllowedGitHubCdnUrl,
  isPinnedGitRef,
  isSafeRepoRelativePath,
  joinSafeRepoPath,
  type LoadedGitHubPackage,
  type LoadedPackagePlugin,
  type LoadedSandboxPlugin,
  type PluginPermission,
} from './packageProtocol.ts';
import { parseDeclarativePluginManifest, parseLocalizedField } from '../plugins/declarativePlugins.ts';

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function cleanText(raw: unknown, maxLen: number): string {
  if (typeof raw !== 'string') return '';
  return raw.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, maxLen);
}

/**
 * Smart CDN ordering:
 * - Pinned tags / commit SHAs: jsDelivr multi-CDN first (global cache + CORS + no GitHub IP rate limit), raw fallback.
 * - Floating branches (e.g. main):
 *   - 'manifest': raw.githubusercontent.com first (instant author iteration), jsDelivr fallback.
 *   - 'asset': cdn.jsdelivr.net/gh first (fast bulk PNG loading without 429), raw fallback.
 */
export function buildSmartRepoBaseUrls(
  repo: ParsedGitHubRepo,
  kind: 'manifest' | 'asset'
): [string, string] {
  const [rawBase, jsdelivrBase] = buildRepoBaseUrls(repo);
  if (kind === 'asset' || isPinnedGitRef(repo.ref)) {
    return [jsdelivrBase, rawBase];
  }
  return [rawBase, jsdelivrBase];
}

/** Parses a comma-separated list of GitHub repo specs (e.g. from `?pkg=a/b,c/d@v1`). */
export function parsePackageSpecList(raw: string | null | undefined): ParsedGitHubRepo[] {
  if (!raw) return [];
  const seen = new Set<string>();
  const out: ParsedGitHubRepo[] = [];
  for (const part of raw.split(',')) {
    if (out.length >= PACKAGE_LIMITS.maxRepos) break;
    const parsed = parseGitHubRepoSpec(part.trim());
    if (!parsed || seen.has(parsed.spec)) continue;
    seen.add(parsed.spec);
    out.push(parsed);
  }
  return out;
}

const VALID_PROP_ANCHORS = new Set<PropAttachAnchor>([
  'head',
  'head_float',
  'hand_R',
  'hand_L',
  'shoulder_R',
  'shoulder_L',
]);

function parseRemoteCopy(raw: unknown, fallbackName: string): CharacterPackCopy {
  const rec = isRecord(raw) ? raw : {};
  const name = cleanText(rec.name, 36) || fallbackName;
  return {
    name,
    studioTitle: cleanText(rec.studioTitle, 48) || `${name} Studio`,
    tagline: cleanText(rec.tagline, 80) || 'Community GitHub Rig',
    featureHint: cleanText(rec.featureHint, 80) || '',
    keywords: cleanText(rec.keywords, 120) || name,
  };
}

/**
 * Parses a remote `pack.json` from a GitHub repository into a full `CharacterPack`
 * whose `rigUrl`, `assetBase`, and `avatar.candidates` point strictly to validated GitHub CDN URLs.
 */
export function parseRemoteCharacterPack(
  raw: unknown,
  opts: {
    repo: ParsedGitHubRepo;
    packPath: string;
    manifestBaseUrl: string;
    assetBaseUrl: string;
    fallbackAssetBaseUrl?: string;
    order?: number;
  }
): CharacterPack {
  if (!isRecord(raw)) {
    throw new Error(`Invalid character pack.json (${opts.packPath})`);
  }
  if (raw.schema !== undefined && raw.schema !== 1) {
    throw new Error(`Unsupported character pack schema in ${opts.packPath}`);
  }
  const rawCharId = cleanText(raw.id, 48);
  if (!rawCharId || !/^[A-Za-z0-9._-]+$/.test(rawCharId)) {
    throw new Error(`Invalid character id in ${opts.packPath}`);
  }

  const packDir = opts.packPath.includes('/')
    ? opts.packPath.slice(0, opts.packPath.lastIndexOf('/'))
    : '';
  const relAssetDirRaw = typeof raw.assetBase === 'string' ? raw.assetBase.trim() : '.';
  const resolvedAssetDir =
    relAssetDirRaw === '.' || relAssetDirRaw === './' || relAssetDirRaw === ''
      ? packDir
      : joinSafeRepoPath(packDir, relAssetDirRaw) ?? packDir;

  const rigFile = typeof raw.rig === 'string' && raw.rig.trim() ? raw.rig.trim() : 'rig.json';
  const rigRelPath = joinSafeRepoPath(resolvedAssetDir, rigFile);
  if (!rigRelPath || !rigRelPath.toLowerCase().endsWith('.json')) {
    throw new Error(`Invalid rig path in ${opts.packPath}`);
  }

  const manifestRoot = opts.manifestBaseUrl.replace(/\/+$/, '');
  const assetRoot = opts.assetBaseUrl.replace(/\/+$/, '');
  const fallbackAssetRoot = opts.fallbackAssetBaseUrl?.replace(/\/+$/, '');

  const rigUrl = `${manifestRoot}/${rigRelPath}`;
  if (!isAllowedGitHubCdnUrl(rigUrl, ['.json'])) {
    throw new Error(`Disallowed rigUrl in ${opts.packPath}`);
  }

  const fullAssetBaseUrl = resolvedAssetDir ? `${assetRoot}/${resolvedAssetDir}` : assetRoot;
  const fullFallbackAssetBaseUrl = fallbackAssetRoot
    ? resolvedAssetDir
      ? `${fallbackAssetRoot}/${resolvedAssetDir}`
      : fallbackAssetRoot
    : undefined;

  const rawAvatar = isRecord(raw.avatar) ? raw.avatar : {};
  const rawCandidates = Array.isArray(rawAvatar.candidates) ? rawAvatar.candidates : [];
  const candidates: string[] = [];
  for (const c of rawCandidates) {
    if (typeof c !== 'string') continue;
    const joined = joinSafeRepoPath(resolvedAssetDir, c);
    if (!joined) continue;
    const url = `${assetRoot}/${joined}`;
    if (isAllowedGitHubCdnUrl(url, ['.png', '.webp', '.jpg', '.jpeg'])) {
      candidates.push(url);
    }
  }
  const badgeStyle = rawAvatar.badgeStyle === 'icon' ? 'icon' : 'portrait';

  const rawRender = isRecord(raw.render) ? raw.render : {};
  const rawShadow = isRecord(rawRender.bangsShadow) ? rawRender.bangsShadow : {};
  const bangsShadow = {
    alpha: typeof rawShadow.alpha === 'number' && Number.isFinite(rawShadow.alpha) ? rawShadow.alpha : 0.18,
    offsetY: typeof rawShadow.offsetY === 'number' && Number.isFinite(rawShadow.offsetY) ? rawShadow.offsetY : 10,
  };

  let eyeGaze: CharacterPack['render']['eyeGaze'];
  if (isRecord(rawRender.eyeGaze)) {
    const g = rawRender.eyeGaze;
    const num = (k: string, fb: number) => (typeof g[k] === 'number' && Number.isFinite(g[k] as number) ? (g[k] as number) : fb);
    eyeGaze = {
      irisX: num('irisX', 12),
      irisUpY: num('irisUpY', 9),
      irisDownY: num('irisDownY', 9),
      pupilX: num('pupilX', 14),
      pupilUpY: num('pupilUpY', 10),
      pupilDownY: num('pupilDownY', 10),
      highlightMainX: num('highlightMainX', 7),
      highlightMainY: num('highlightMainY', 5),
      highlightSubX: num('highlightSubX', 5),
      highlightSubY: num('highlightSubY', 4),
    };
  }

  const rawI18n = isRecord(raw.i18n) ? raw.i18n : {};
  const enCopy = parseRemoteCopy(rawI18n.en ?? rawI18n['zh-CN'], rawCharId);
  const zhCopy = parseRemoteCopy(rawI18n['zh-CN'] ?? rawI18n.en, enCopy.name);
  const i18n: CharacterPack['i18n'] = {
    'zh-CN': zhCopy,
    en: enCopy,
  };
  for (const loc of ['zh-TW', 'ja', 'ko'] as const) {
    if (isRecord(rawI18n[loc])) {
      (i18n as Record<PackLocale, CharacterPackCopy>)[loc] = parseRemoteCopy(rawI18n[loc], enCopy.name);
    }
  }

  const props: CharacterPropSpec[] = [];
  if (Array.isArray(raw.props)) {
    for (const p of raw.props) {
      if (!isRecord(p)) continue;
      const pid = cleanText(p.id, 32);
      const icon = cleanText(p.icon, 4) || '✨';
      const attach = p.attach as PropAttachAnchor;
      if (!pid || !VALID_PROP_ANCHORS.has(attach) || !isRecord(p.label)) continue;
      const zh = cleanText(p.label['zh-CN'], 24) || pid;
      const en = cleanText(p.label.en, 24) || zh;
      props.push({
        id: pid,
        icon,
        attach,
        label: { 'zh-CN': zh, en },
        keywords: cleanText(p.keywords, 64) || pid,
      });
    }
  }

  const accent =
    typeof raw.accent === 'string' && /^#[0-9a-fA-F]{6}$/.test(raw.accent.trim())
      ? raw.accent.trim()
      : '#2E7EF7';
  const license = cleanText(raw.license, 48) || 'See Repository License';
  const namespacedId = `gh:${opts.repo.spec}:${rawCharId}` as CharacterId;

  return {
    schema: 1,
    id: namespacedId,
    order: opts.order ?? 100,
    accent,
    assetBase: fullAssetBaseUrl,
    rigUrl,
    avatar: { candidates, badgeStyle },
    render: {
      bangsShadow, eyeGaze, backHairDrape: rawRender.backHairDrape === true,
      portraitHeight: typeof rawRender.portraitHeight === 'number' && Number.isFinite(rawRender.portraitHeight) &&
        rawRender.portraitHeight > 0 ? rawRender.portraitHeight : undefined,
      outwardArmScale: typeof rawRender.outwardArmScale === 'number' &&
        rawRender.outwardArmScale >= 0 && rawRender.outwardArmScale <= 1 ? rawRender.outwardArmScale : undefined,
    },
    props,
    license,
    i18n,
    remoteSource: {
      repoSpec: opts.repo.spec,
      repoUrl: opts.repo.repoUrl,
      author: opts.repo.owner,
      assetBaseUrl: fullAssetBaseUrl,
      fallbackAssetBaseUrl: fullFallbackAssetBaseUrl,
    },
  };
}

async function fetchJsonWithFallback(
  urls: readonly string[],
  fetchImpl: typeof fetch
): Promise<{ json: unknown; baseIndex: number } | null> {
  for (let i = 0; i < urls.length; i++) {
    try {
      const res = await fetchImpl(urls[i], { cache: 'no-cache' });
      if (!res.ok) continue;
      const json = (await res.json()) as unknown;
      return { json, baseIndex: i };
    } catch {
      // Try next CDN
    }
  }
  return null;
}

async function fetchTextWithFallback(
  urls: readonly string[],
  fetchImpl: typeof fetch
): Promise<string | null> {
  for (const url of urls) {
    try {
      const res = await fetchImpl(url, { cache: 'no-cache' });
      if (!res.ok) continue;
      const text = await res.text();
      if (text.length <= PACKAGE_LIMITS.maxSandboxCodeBytes) return text;
    } catch {
      // Try next CDN
    }
  }
  return null;
}

/** Fetches the source code for a sandbox plugin safely (enforcing size cap and host allowlist). */
export async function fetchSandboxPluginSource(
  plugin: LoadedSandboxPlugin,
  fetchImpl: typeof fetch = fetch
): Promise<string> {
  const repo = parseGitHubRepoSpec(plugin.repoSpec);
  if (!repo) throw new Error('Invalid plugin repo spec');
  const [primary, fallback] = buildSmartRepoBaseUrls(repo, 'manifest');
  const urls = [`${primary}/${plugin.entryPath}`, `${fallback}/${plugin.entryPath}`].filter((u) =>
    isAllowedGitHubCdnUrl(u, ['.html', '.htm', '.js', '.mjs'])
  );
  const source = await fetchTextWithFallback(urls, fetchImpl);
  if (source === null) {
    throw new Error(`Failed to fetch sandbox plugin source (${plugin.entryPath})`);
  }
  return source;
}

/**
 * Fetches and parses a GitHub repository as a unified LangCore package.
 * Discovery order:
 * 1. `langcore.json` (unified manifest: characters + accessories + plugins)
 * 2. `accessories.json` (backward-compatible accessories-only repo)
 * 3. `pack.json` (standalone remote character pack repo)
 */
export async function fetchGitHubPackage(
  rawSpec: string,
  fetchImpl: typeof fetch = fetch
): Promise<LoadedGitHubPackage> {
  const repo = parseGitHubRepoSpec(rawSpec);
  if (!repo) {
    throw new Error('Invalid GitHub repository format. Use owner/repo or https://github.com/owner/repo');
  }

  const manifestBases = buildSmartRepoBaseUrls(repo, 'manifest');
  const assetBases = buildSmartRepoBaseUrls(repo, 'asset');

  // 1. Try langcore.json
  const langcoreRes = await fetchJsonWithFallback(
    manifestBases.map((b) => `${b}/langcore.json`),
    fetchImpl
  );

  if (langcoreRes && isRecord(langcoreRes.json)) {
    const obj = langcoreRes.json;
    if (obj.schema !== 1) {
      throw new Error('Unsupported langcore.json schema (expected schema: 1)');
    }
    const manifestBaseUrl = manifestBases[langcoreRes.baseIndex];
    const assetBaseUrl = assetBases[0];
    const fallbackAssetBaseUrl = assetBases[1];

    const parsedName = parseLocalizedField(obj.name, 48) ?? { fallback: repo.repo, localized: {} };
    const description = cleanText(obj.description, 180);
    const author = cleanText(obj.author, 48) || repo.owner;
    const license = cleanText(obj.license, 48) || '';

    // Parse characters[]
    const characters: CharacterPack[] = [];
    if (Array.isArray(obj.characters)) {
      let order = 100;
      for (const entry of obj.characters) {
        if (characters.length >= PACKAGE_LIMITS.maxCharactersPerRepo) break;
        const packPath = isRecord(entry) ? entry.pack : typeof entry === 'string' ? entry : null;
        if (!isSafeRepoRelativePath(packPath, ['.json'])) continue;
        const packRes = await fetchJsonWithFallback(
          manifestBases.map((b) => `${b}/${packPath}`),
          fetchImpl
        );
        if (!packRes) continue;
        try {
          const charPack = parseRemoteCharacterPack(packRes.json, {
            repo,
            packPath,
            manifestBaseUrl: manifestBases[packRes.baseIndex],
            assetBaseUrl,
            fallbackAssetBaseUrl,
            order: order++,
          });
          characters.push(charPack);
        } catch {
          // Skip malformed character entry rather than failing the whole repo
        }
      }
    }

    // Parse accessories[] (inline array or delegate to parseAccessoriesManifest)
    let accessories: RepoAccessoryItem[] = [];
    if (Array.isArray(obj.accessories) && obj.accessories.length > 0) {
      const parsedAcc = parseAccessoriesManifest(
        { schema: 1, name: parsedName.fallback, author, license, items: obj.accessories },
        repo,
        assetBaseUrl
      );
      accessories = parsedAcc.items;
    }

    // Parse plugins[]
    const plugins: LoadedPackagePlugin[] = [];
    if (Array.isArray(obj.plugins)) {
      const seenPluginIds = new Set<string>();
      for (const entry of obj.plugins) {
        if (plugins.length >= PACKAGE_LIMITS.maxPluginsPerRepo) break;
        if (!isRecord(entry)) continue;
        const pluginId = cleanText(entry.id, 48);
        if (!pluginId || !/^[A-Za-z0-9._-]+$/.test(pluginId) || seenPluginIds.has(pluginId)) continue;
        const kind = entry.kind === 'sandbox' ? 'sandbox' : 'declarative';
        const fallbackName = parseLocalizedField(entry.name, 40) ?? { fallback: pluginId, localized: {} };
        const fallbackDesc = cleanText(entry.description, 160);

        if (kind === 'declarative') {
          if (!isSafeRepoRelativePath(entry.entry, ['.json'])) continue;
          const entryPath = entry.entry.trim().replace(/^\.\//, '');
          const pluginRes = await fetchJsonWithFallback(
            manifestBases.map((b) => `${b}/${entryPath}`),
            fetchImpl
          );
          if (!pluginRes) continue;
          const pluginDir = entryPath.includes('/') ? entryPath.slice(0, entryPath.lastIndexOf('/')) : '';
          try {
            const loaded = parseDeclarativePluginManifest(pluginRes.json, {
              repo,
              pluginId,
              pluginDir,
              entryPath,
              assetBaseUrl,
              fallbackName,
              fallbackDescription: fallbackDesc,
            });
            seenPluginIds.add(pluginId);
            plugins.push(loaded);
          } catch {
            // Skip invalid plugin JSON
          }
        } else {
          if (!isSafeRepoRelativePath(entry.entry, ['.html', '.htm', '.js', '.mjs'])) continue;
          const entryPath = entry.entry.trim().replace(/^\.\//, '');
          const entryUrl = `${manifestBaseUrl}/${entryPath}`;
          if (!isAllowedGitHubCdnUrl(entryUrl, ['.html', '.htm', '.js', '.mjs'])) continue;

          const perms: PluginPermission[] = [];
          if (Array.isArray(entry.permissions)) {
            for (const p of entry.permissions) {
              if (typeof p === 'string' && PLUGIN_PERMISSION_SET.has(p) && !perms.includes(p as PluginPermission)) {
                perms.push(p as PluginPermission);
              }
            }
          }
          const rawUi = isRecord(entry.ui) ? entry.ui : {};
          const uiMode = rawUi.mode === 'widget' ? 'widget' : 'headless';
          const widgetWidth =
            typeof rawUi.width === 'number' && Number.isFinite(rawUi.width)
              ? Math.max(180, Math.min(PACKAGE_LIMITS.maxWidgetWidth, Math.round(rawUi.width)))
              : 280;
          const widgetHeight =
            typeof rawUi.height === 'number' && Number.isFinite(rawUi.height)
              ? Math.max(100, Math.min(PACKAGE_LIMITS.maxWidgetHeight, Math.round(rawUi.height)))
              : 180;

          seenPluginIds.add(pluginId);
          plugins.push({
            kind: 'sandbox',
            id: pluginId,
            key: `${repo.spec}:plugin:${pluginId}`,
            name: fallbackName.fallback,
            names: fallbackName.localized,
            description: fallbackDesc,
            repoSpec: repo.spec,
            repoUrl: repo.repoUrl,
            entryPath,
            entryUrl,
            sourceUrl: `${repo.repoUrl}/blob/${repo.ref}/${entryPath}`,
            uiMode,
            widgetWidth,
            widgetHeight,
            permissions: perms,
          });
        }
      }
    }

    return {
      repo,
      manifestKind: 'unified',
      name: parsedName.fallback,
      names: parsedName.localized,
      description,
      author,
      license,
      characters,
      accessories,
      plugins,
    };
  }

  // 2. Fallback: accessories.json (backward compatible)
  const accRes = await fetchJsonWithFallback(
    manifestBases.map((b) => `${b}/accessories.json`),
    fetchImpl
  );
  if (accRes) {
    const loaded = parseAccessoriesManifest(accRes.json, repo, assetBases[0]);
    return {
      repo,
      manifestKind: 'accessories',
      name: loaded.name,
      names: {},
      description: loaded.description,
      author: loaded.author,
      license: loaded.license,
      characters: [],
      accessories: loaded.items,
      plugins: [],
    };
  }

  // 3. Fallback: standalone pack.json (character-only repo)
  const packRes = await fetchJsonWithFallback(
    manifestBases.map((b) => `${b}/pack.json`),
    fetchImpl
  );
  if (packRes) {
    const charPack = parseRemoteCharacterPack(packRes.json, {
      repo,
      packPath: 'pack.json',
      manifestBaseUrl: manifestBases[packRes.baseIndex],
      assetBaseUrl: assetBases[0],
      fallbackAssetBaseUrl: assetBases[1],
    });
    return {
      repo,
      manifestKind: 'character',
      name: charPack.i18n.en.name,
      names: { 'zh-CN': charPack.i18n['zh-CN'].name, en: charPack.i18n.en.name },
      description: charPack.i18n.en.tagline,
      author: repo.owner,
      license: charPack.license,
      characters: [charPack],
      accessories: [],
      plugins: [],
    };
  }

  throw new Error(
    `Could not find langcore.json, accessories.json, or pack.json in ${repo.spec}. Ensure the repository is public.`
  );
}
