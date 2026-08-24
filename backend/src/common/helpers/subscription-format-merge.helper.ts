import { TRequestTemplateTypeKeys } from '@remnawave/backend-contract';

/**
 * Splices a companion subscription's nodes into a primary subscription's body, in whichever
 * format the panel already rendered both in (base64 URI list / Clash YAML / sing-box JSON /
 * Xray JSON). Ported from the merge logic in
 * https://github.com/Mrvibecodic/remnawave-subscription-middleware (lib/addsub.php,
 * lib/squadconf.php, lib/substitution.php), adapted to operate on values axios already
 * decoded/parsed instead of re-parsing raw strings.
 *
 * Never throws: any shape mismatch or unexpected input results in `{ merged: false }` and the
 * original main body is returned untouched.
 */
export interface IMergeResult {
    body: unknown;
    merged: boolean;
}

const CLASH_LIKE_CLIENT_TYPES: ReadonlySet<TRequestTemplateTypeKeys> = new Set([
    'clash',
    'mihomo',
    'stash',
]);

export function mergeSubscriptionBody(
    mainBody: unknown,
    companionBody: unknown,
    clientType: TRequestTemplateTypeKeys | undefined,
    label: string,
    xrayJsonMergeEnabled: boolean,
    companionFirst = false,
): IMergeResult {
    try {
        if (typeof mainBody === 'string' && typeof companionBody === 'string') {
            return clientType && CLASH_LIKE_CLIENT_TYPES.has(clientType)
                ? mergeClashYaml(mainBody, companionBody, label)
                : mergeBase64(mainBody, companionBody, label, companionFirst);
        }

        if (isPlainObjectOrArray(mainBody) && isPlainObjectOrArray(companionBody)) {
            if (isSingboxShape(mainBody)) {
                return isSingboxShape(companionBody)
                    ? mergeSingbox(mainBody, companionBody, label)
                    : { body: mainBody, merged: false };
            }

            if (!xrayJsonMergeEnabled) return { body: mainBody, merged: false };

            return mergeXray(mainBody, companionBody, label, companionFirst);
        }

        return { body: mainBody, merged: false };
    } catch {
        return { body: mainBody, merged: false };
    }
}

function isPlainObjectOrArray(v: unknown): v is Record<string, unknown> | unknown[] {
    return !!v && typeof v === 'object';
}

function deepClone<T>(v: T): T {
    return JSON.parse(JSON.stringify(v)) as T;
}

function yamlQuote(s: string): string {
    return `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

/* -------------------------------------------------------------------------- */
/* base64 URI list                                                            */
/* -------------------------------------------------------------------------- */

function labelUri(line: string, label: string): string {
    if (!label) return line;
    const hashIdx = line.indexOf('#');
    if (hashIdx === -1) return `${line}#${encodeURIComponent(label)}`;
    const remark = decodeURIComponent(line.slice(hashIdx + 1));
    return `${line.slice(0, hashIdx)}#${encodeURIComponent(`${label} ${remark}`)}`;
}

function isUriNodeLine(line: string): boolean {
    return /^[a-z][a-z0-9+.-]*:\/\//i.test(line);
}

function mergeBase64(
    a: string,
    b: string,
    label: string,
    companionFirst: boolean,
): IMergeResult {
    const da = Buffer.from(a.trim(), 'base64').toString('utf-8');
    const db = Buffer.from(b.trim(), 'base64').toString('utf-8');
    if (!db) return { body: a, merged: false };

    const existing = new Set<string>();
    for (const raw of da.split(/\r\n|\r|\n/)) {
        const ln = raw.trim();
        if (ln) existing.add(ln);
    }

    const toAdd: string[] = [];
    for (const raw of db.split(/\r\n|\r|\n/)) {
        const ln = raw.trim();
        const isMergeableLine = companionFirst
            ? isUriNodeLine(ln)
            : Boolean(ln && ln.includes('://'));
        if (!isMergeableLine) continue;
        const labeled = labelUri(ln, label);
        if (existing.has(ln) || existing.has(labeled)) continue;
        existing.add(labeled);
        toAdd.push(labeled);
    }

    if (toAdd.length === 0) return { body: a, merged: false };

    const sep = da.includes('\r\n') ? '\r\n' : '\n';
    const mainBody = da.replace(/[\r\n]+$/, '');
    let merged: string;

    if (companionFirst) {
        const mainLines = mainBody.split(/\r\n|\r|\n/);
        const firstMainNodeIndex = mainLines.findIndex((raw) => isUriNodeLine(raw.trim()));
        const insertionIndex = firstMainNodeIndex === -1 ? mainLines.length : firstMainNodeIndex;

        // Keep primary subscription metadata at the top, but place companion nodes before its
        // nodes for clients such as Happ and INCY that preserve URI-list order.
        mainLines.splice(insertionIndex, 0, ...toAdd);
        merged = mainLines.join(sep);
    } else {
        merged = mainBody + sep + toAdd.join(sep);
    }

    return { body: Buffer.from(merged, 'utf-8').toString('base64'), merged: true };
}

/* -------------------------------------------------------------------------- */
/* Clash-family YAML (Clash / Mihomo / Stash)                                 */
/* -------------------------------------------------------------------------- */

function clashItemName(lines: string[]): string {
    for (const ln of lines) {
        let m = ln.match(/^\s*-\s*\{.*?\bname:\s*("?)([^",}]+)\1/);
        if (m) return m[2].trim();
        m = ln.match(/^\s*-\s*name:\s*("?)(.*?)\1\s*$/);
        if (m) return m[2].trim();
        m = ln.match(/^\s*name:\s*("?)(.*?)\1\s*$/);
        if (m) return m[2].trim();
    }
    return '';
}

function clashRename(lines: string[], newName: string): string[] {
    const q = yamlQuote(newName);
    const out = [...lines];
    for (let i = 0; i < out.length; i++) {
        const ln = out[i];
        let m = ln.match(/^(\s*-\s*\{.*?\bname:\s*)("?)([^",}]+)(\2)(.*)$/);
        if (m) {
            out[i] = m[1] + q + m[5];
            return out;
        }
        m = ln.match(/^(\s*-\s*name:\s*).*$/);
        if (m) {
            out[i] = m[1] + q;
            return out;
        }
        m = ln.match(/^(\s*name:\s*).*$/);
        if (m) {
            out[i] = m[1] + q;
            return out;
        }
    }
    return out;
}

function clashNames(yaml: string): Set<string> {
    const out = new Set<string>();
    for (const ln of yaml.split(/\r\n|\r|\n/)) {
        let m = ln.match(/^\s*-\s*\{.*?\bname:\s*("?)([^",}]+)\1/);
        if (m) {
            out.add(m[2].trim());
            continue;
        }
        m = ln.match(/^\s*-\s*name:\s*("?)(.*?)\1\s*$/);
        if (m) out.add(m[2].trim());
    }
    return out;
}

function clashExtract(yaml: string): { blocks: string[]; names: string[] } {
    const lines = yaml.split(/\r\n|\r|\n/);
    let inList = false;
    const items: string[][] = [];
    let cur: string[] | null = null;
    let listIndent: number | null = null;

    for (const line of lines) {
        if (!inList) {
            if (/^proxies:\s*\[\s*\]\s*$/.test(line)) return { blocks: [], names: [] };
            if (/^proxies:\s*$/.test(line)) inList = true;
            continue;
        }
        if (line !== '' && /^\S/.test(line)) break;
        const m = line.match(/^(\s*)-\s/);
        if (m) {
            const ind = m[1].length;
            if (listIndent === null) listIndent = ind;
            if (ind === listIndent) {
                if (cur !== null) items.push(cur);
                cur = [line];
                continue;
            }
        }
        if (cur !== null) cur.push(line);
    }
    if (cur !== null) items.push(cur);

    const blocks: string[] = [];
    const names: string[] = [];
    for (const it of items) {
        const name = clashItemName(it);
        if (!name) continue;
        blocks.push(it.join('\n'));
        names.push(name);
    }
    return { blocks, names };
}

function insertClashProxies(body: string, blocks: string[], names: string[]): string {
    const nl = body.includes('\r\n') ? '\r\n' : '\n';
    const lines = body.split(/\r\n|\r|\n/);
    const out: string[] = [];
    let injected = false;
    let seenTop = false;
    let inList = false;
    let itemIndent: string | null = null;
    let keyIndent = 0;

    const flushGroupList = () => {
        const ind = itemIndent !== null ? itemIndent : ' '.repeat(keyIndent);
        for (const n of names) out.push(`${ind}- ${yamlQuote(n)}`);
    };

    for (const line of lines) {
        if (inList) {
            const mm = line.match(/^(\s*)-\s/);
            if (mm && mm[1].length >= keyIndent) {
                if (itemIndent === null) itemIndent = mm[1];
                out.push(line);
                continue;
            }
            flushGroupList();
            inList = false;
        }

        if (!injected && /^proxies:\s*\[\s*\]\s*$/.test(line)) {
            out.push('proxies:');
            for (const b of blocks) for (const bl of b.split('\n')) out.push(bl);
            injected = true;
            seenTop = true;
            continue;
        }
        if (!injected && /^proxies:\s*$/.test(line)) {
            out.push(line);
            for (const b of blocks) for (const bl of b.split('\n')) out.push(bl);
            injected = true;
            seenTop = true;
            continue;
        }
        if (/^proxies:/.test(line)) seenTop = true;

        const m = line.match(/^(\s+)proxies:\s*$/);
        if (m) {
            out.push(line);
            inList = true;
            itemIndent = null;
            keyIndent = m[1].length;
            continue;
        }
        out.push(line);
    }

    if (inList) flushGroupList();

    if (!injected && !seenTop) {
        out.push('proxies:');
        for (const b of blocks) for (const bl of b.split('\n')) out.push(bl);
    }

    return out.join(nl);
}

function mergeClashYaml(a: string, b: string, label: string): IMergeResult {
    const { blocks, names } = clashExtract(b);
    if (blocks.length === 0) return { body: a, merged: false };

    const existing = clashNames(a);
    const finalBlocks: string[] = [];
    const finalNames: string[] = [];

    blocks.forEach((blockIn, i) => {
        let blk = blockIn;
        let nm = names[i];
        if (label) {
            const nm2 = `${label} ${nm}`;
            blk = clashRename(blk.split('\n'), nm2).join('\n');
            nm = nm2;
        }
        if (existing.has(nm)) return;
        existing.add(nm);
        finalBlocks.push(blk);
        finalNames.push(nm);
    });

    if (finalBlocks.length === 0) return { body: a, merged: false };
    return { body: insertClashProxies(a, finalBlocks, finalNames), merged: true };
}

/* -------------------------------------------------------------------------- */
/* sing-box JSON                                                              */
/* -------------------------------------------------------------------------- */

function isSingboxShape(obj: unknown): obj is Record<string, unknown> {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return false;
    const o = obj as Record<string, unknown>;
    if (!Array.isArray(o.outbounds)) return false;
    if (o.routing !== undefined || o.policy !== undefined || o.stats !== undefined) return false;

    const inbounds = Array.isArray(o.inbounds) ? o.inbounds : undefined;
    const firstInbound = inbounds?.[0] as Record<string, unknown> | undefined;
    if (firstInbound && firstInbound.protocol !== undefined) return false;

    if (o.route !== undefined || o.endpoints !== undefined || o.experimental !== undefined) {
        return true;
    }
    const log = o.log as Record<string, unknown> | undefined;
    if (log && typeof log === 'object' && log.level !== undefined) return true;
    if (firstInbound && firstInbound.type !== undefined) return true;

    return false;
}

const SINGBOX_NON_NODE_TYPES = new Set(['selector', 'urltest', 'direct', 'block', 'dns']);

function isSingboxNode(o: unknown): o is Record<string, unknown> {
    if (!o || typeof o !== 'object' || Array.isArray(o)) return false;
    const obj = o as Record<string, unknown>;
    const type = typeof obj.type === 'string' ? obj.type : '';
    if (!type || obj.tag === undefined) return false;
    return !SINGBOX_NON_NODE_TYPES.has(type);
}

function mergeSingbox(a: Record<string, unknown>, b: Record<string, unknown>, label: string): IMergeResult {
    const oa = deepClone(a);
    const outboundsA = oa.outbounds as Record<string, unknown>[];
    const outboundsB = (b.outbounds as unknown[]) ?? [];

    const existing = new Set<string>();
    for (const o of outboundsA) {
        if (o && typeof o === 'object' && typeof o.tag === 'string') existing.add(o.tag);
    }

    const added: string[] = [];
    for (const node of outboundsB) {
        if (!isSingboxNode(node)) continue;
        const clone = deepClone(node);
        let tag = String(clone.tag);
        if (label) tag = `${label} ${tag}`;
        const base = tag;
        let i = 1;
        while (existing.has(tag)) {
            i++;
            tag = `${base} ${i}`;
        }
        clone.tag = tag;
        existing.add(tag);
        outboundsA.push(clone);
        added.push(tag);
    }

    if (added.length === 0) return { body: a, merged: false };

    for (const o of outboundsA) {
        if (
            o &&
            typeof o === 'object' &&
            (o.type === 'selector' || o.type === 'urltest') &&
            Array.isArray(o.outbounds)
        ) {
            const groupOutbounds = o.outbounds as unknown[];
            for (const tag of added) {
                if (!groupOutbounds.includes(tag)) groupOutbounds.push(tag);
            }
        }
    }

    return { body: oa, merged: true };
}

/* -------------------------------------------------------------------------- */
/* Xray / v2ray JSON (opt-in: see SUBSCRIPTION_MERGE_XRAY_JSON_ENABLED)       */
/* -------------------------------------------------------------------------- */

const XRAY_NON_NODE_PROTOCOLS = new Set(['freedom', 'blackhole', 'dns']);

function isXrayNode(o: unknown): o is Record<string, unknown> {
    if (!o || typeof o !== 'object' || Array.isArray(o)) return false;
    const proto = typeof (o as Record<string, unknown>).protocol === 'string'
        ? ((o as Record<string, unknown>).protocol as string)
        : '';
    if (!proto) return false;
    return !XRAY_NON_NODE_PROTOCOLS.has(proto);
}

function xrayCollectNodes(ob: unknown): Record<string, unknown>[] {
    const nodes: Record<string, unknown>[] = [];
    if (isPlainObjectOrArray(ob) && !Array.isArray(ob) && Array.isArray(ob.outbounds)) {
        for (const o of ob.outbounds as unknown[]) if (isXrayNode(o)) nodes.push(o);
        return nodes;
    }
    if (Array.isArray(ob)) {
        for (const el of ob) {
            if (isPlainObjectOrArray(el) && !Array.isArray(el) && Array.isArray(el.outbounds)) {
                for (const o of el.outbounds as unknown[]) if (isXrayNode(o)) nodes.push(o);
            }
        }
    }
    return nodes;
}

function xrayConfigs(o: unknown): Record<string, unknown>[] {
    if (isPlainObjectOrArray(o) && !Array.isArray(o) && Array.isArray(o.outbounds)) {
        return [o];
    }
    const out: Record<string, unknown>[] = [];
    if (Array.isArray(o)) {
        for (const el of o) {
            if (isPlainObjectOrArray(el) && !Array.isArray(el) && Array.isArray(el.outbounds)) {
                out.push(el);
            }
        }
    }
    return out;
}

function mergeXray(
    a: Record<string, unknown> | unknown[],
    b: Record<string, unknown> | unknown[],
    label: string,
    companionFirst: boolean,
): IMergeResult {
    if (Array.isArray(a)) {
        const cfgs = xrayConfigs(b);
        if (cfgs.length === 0) return { body: a, merged: false };

        const oa = deepClone(a);
        const existing = new Set<string>();
        for (const el of oa) {
            if (isPlainObjectOrArray(el) && !Array.isArray(el) && typeof el.remarks === 'string') {
                existing.add(el.remarks);
            }
        }

        const toMerge: Record<string, unknown>[] = [];
        for (const cfg of cfgs) {
            const clone = deepClone(cfg);
            let nm = typeof clone.remarks === 'string' ? clone.remarks.trim() : '';
            if (label) nm = `${label} ${nm}`.trim();
            if (nm) {
                const base = nm;
                let i = 1;
                while (existing.has(nm)) {
                    i++;
                    nm = `${base} ${i}`;
                }
                clone.remarks = nm;
                existing.add(nm);
            }
            toMerge.push(clone);
        }

        if (companionFirst) {
            oa.unshift(...toMerge);
        } else {
            oa.push(...toMerge);
        }

        return { body: oa, merged: true };
    }

    const nodes = xrayCollectNodes(b);
    if (nodes.length === 0) return { body: a, merged: false };
    if (!Array.isArray(a.outbounds)) return { body: a, merged: false };

    const oa = deepClone(a);
    const outbounds = oa.outbounds as Record<string, unknown>[];

    const used = new Set<string>();
    for (const ex of outbounds) {
        if (ex && typeof ex === 'object' && typeof ex.tag === 'string' && ex.tag !== '') {
            used.add(ex.tag);
        }
    }

    for (const node of nodes) {
        const clone = deepClone(node);
        if (typeof clone.tag === 'string' && clone.tag !== '') {
            const base = clone.tag;
            let nm = base;
            let i = 1;
            while (used.has(nm)) {
                i++;
                nm = `${base}-${i}`;
            }
            if (nm !== base) clone.tag = nm;
            used.add(nm);
        }
        outbounds.push(clone);
    }

    return { body: oa, merged: true };
}
