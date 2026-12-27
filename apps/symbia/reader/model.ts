import type { Context } from "../core";
import type { Accessor, Signal, ViewRef } from "nsh";
import { statementText } from "../domain/knowledge";

export type Post = {
  id: string; title: string; body: string; author: string; version: number; createdAt: string;
  agent?: string; status: string; reason?:string; conditions?: string; reports?: Record<string, number>;
  comments: number; likes: number; bookmarks: number; images?: Photo[]; questions?: Question[];
};
export type Photo = { id: string; caption?: string };
export type Comment = {
  id: string; body: string; author: string; createdAt: string; parent?: string; questionId?: string;
};
export type DiscussionReport = {
  status: "pending" | "running" | "done" | "failed" | "uncertain" | "empty";
  model?: string; included: number; total: number; partial: boolean;
  blocks: {body: string; sources: {id: string; excerpt: string}[]}[];
};
export type Question = {
  id: string; author: string; body: string; status: string; revision: number; demands?: number;
};
export type Prompt = "ai" | "ask" | "feedback" | "history" | "report" | "withdraw" | "public";
export type Submission = { type: Prompt; question?: Question };
export type Term = { label: string; description: string; excerpt: string };
export type Claim = {
  id: string; body: string; proposition?: string | null; excerpt: string; conditions?: string; status: string;
  sourceKind: string; sourceId?: string; item: string; sourceVersion: number; kind: string; correction?: string; corrected?: boolean;
  concepts?: {id: string; name: string; label?: string}[];
};
export type Detail = {
  item: Post; comments: Comment[]; related?: Post[]; revisions?: Post[];
  reading?: {status?: string; terms?: Term[]; summary?: string; model?: string; discussion?: DiscussionReport; relatedPending?: boolean};
  graph?: {claims?: Claim[]; concepts?: {id:string; description:string}[]; relations?: any[]};
  answers?: any[]; links?: any[]; backlinks?: any[]; nextBacklinkCursor?: string;
  evidence?: any[]; practices?: any[];
};
export type Discussion = {
  comments: Accessor<Comment[]>; questions: Signal<Question[]>; answers: Signal<any[]>; evidence: Signal<any[]>;
  reply: Signal<{label: string; parent?: string; questionId?: string} | null>;
  jump: () => void; show: (type: string, id: string) => void;
  anchor: (type: string, id: string, ref: ViewRef, expand?: () => void) => void;
  prompt: (type: Prompt, question?: Question) => void;
  count: Accessor<number>;
};
export type ReaderProps = { ctx: Context; detail: Detail; thread: Discussion };
export const enc = encodeURIComponent;

export function person(ctx: Context, id: string) {
  const state = ctx.state();
  return state.user?.id === id ? state.user : state.users?.find((p: any) => p.id === id) || { id, name: id };
}

export function date(value: string) {
  const d = new Date(value);
  if (!Number.isFinite(d.getTime())) return "";
  const mm = (v: number) => String(v).padStart(2,"0");
  return (d.getMonth()+1)+"月"+d.getDate()+"日 "+mm(d.getHours())+":"+mm(d.getMinutes());
}

// Keep the retry key until the server acknowledges this exact payload.
export function submission(ctx: Context) {
  let signature = "", key = "";
  return async (path: string, body: any) => {
    const next = JSON.stringify([path, body]);
    if (signature !== next) {
      key = crypto.randomUUID();
      signature = next;
    }
    const result = await ctx.api(path, body, { key });
    signature = "";
    return result;
  };
}

function articleSource(c: Claim) {
  return c.id && c.sourceKind === "item" && c.item && (!c.sourceId || c.sourceId === c.item) &&
    Number.isInteger(c.sourceVersion) && c.sourceVersion > 0 && c.status !== "superseded" &&
    ["method","observation","report"].includes(c.kind) && c.excerpt?.trim();
}

// The community list and the article guide use the same formal statement.
// Older responses can contain a serialized payload in a text field.
export function articleProposition(c: Claim) {
  if (!articleSource(c) || c.corrected || c.correction) return "";
  const text = statementText(c.proposition);
  if (text.startsWith("{") || text.startsWith("[")) {
    try { JSON.parse(text); return ""; } catch { /* Prose may also start with a bracket. */ }
  }
  return text;
}

function claims(d: Detail) {
  const status = d.reading?.status;
  if (status && status !== "done") return [];
  return (d.graph?.claims || []).filter(c =>
    c.item === d.item.id && c.sourceVersion === d.item.version && articleSource(c) &&
    d.item.body?.includes(c.excerpt));
}

export function points(d: Detail) {
  const seen = new Set<string>();
  return claims(d).flatMap(c => {
    const text = articleProposition(c);
    if (!text || seen.has(text)) return [];
    seen.add(text);
    return [{...c, text}];
  });
}

const normalized = (s: string) => s.normalize("NFKC").toLowerCase().replace(/\s+/gu, "").replace(/[。.!?…]+$/u,"");
export function summary(d: Detail) {
  const r = d.reading;
  const text = r?.summary?.trim();
  return text && (!r?.status || (r.status === "done" && normalized(text) !== normalized(d.item.body || ""))) ? text : "";
}

// A summary is one snapshot. Never remove a missing source while keeping
// the assertion it was meant to support, or infer authors from model text.
export function discussionBlocks(report: DiscussionReport | undefined, comments: Comment[]) {
  type Block = {body: string; sources: {comment: Comment; excerpt: string}[]};
  const result: Block[] = [];
  if (report?.status!=="done" || !Array.isArray(report.blocks) ||
      !Number.isInteger(report.total) || !Number.isInteger(report.included) ||
      report.total>comments.length || report.included<1 || report.included>report.total ||
      (!report.partial && report.included!==report.total)) return [];
  const byId = new Map(comments.map(c=>[c.id,c]));
  const cited = new Set<string>();
  for (const block of report.blocks) {
    if (typeof block?.body!=="string" || !block.body.trim() ||
        !Array.isArray(block.sources) || !block.sources.length) return [];
    const sources: Block["sources"] = [];
    for (const ref of block.sources) {
      const comment = byId.get(ref?.id);
      if (!comment || comment.author==="symbia" || sources.some(s=>s.comment===comment) ||
          typeof ref.excerpt!=="string" || !ref.excerpt.trim() ||
          !comment.body.includes(ref.excerpt)) return [];
      cited.add(comment.id);
      sources.push({comment,excerpt:ref.excerpt});
    }
    result.push({body:block.body,sources});
  }
  return cited.size<=report.included ? result : [];
}

export function terms(d: Detail) {
  if (d.reading?.status && d.reading.status !== "done") return [];
  const seen = new Set<string>();
  const result: Term[] = [];
  const add = (label: string, description: string | undefined, excerpt: string, claim?:string) => {
    if (!label || !description || !excerpt?.includes(label) || !d.item.body?.includes(excerpt)) return;
    const key = normalized(label);
    const def = normalized(description);
    if ([...label].length < 2 || seen.has(key) || !def || !key || def === key ||
        def === normalized(excerpt) || (claim && def === normalized(claim))) return;
    seen.add(key);
    result.push({label,description,excerpt});
  };
  for (const t of d.reading?.terms || []) add(t.label,t.description,t.excerpt);
  for (const c of claims(d)) for (const m of c.concepts || []) {
    add(m.label || m.name,d.graph?.concepts?.find(t => t.id === m.id)?.description,c.excerpt,c.body);
  }
  return result.sort((a,b) => b.label.length-a.label.length);
}

export const relationKinds: Record<string,string[]> = {
  conflicts:["不同观点","contrast","#b3261e"], supports:["相互支持","agree","#00775c"],
  transfer:["方法借鉴","trend","#5944ca"], equivalent:["相同概念","link","#5944ca"],
  related:["延伸阅读","book","#5944ca"],
};
export type Related = {
  id: string; title: string; kind: string; reason: string; here?: string; there?: string;
  conditions?: string; uncertainty?: string; disputed?: boolean;
};
export function groups(d: Detail) {
  if (d.reading?.status && d.reading.status !== "done") return [];
  const found = new Map<string,Related>();
  for (const r of d.graph?.relations || []) {
    const here = r.leftItem === d.item.id ? "left" : r.rightItem === d.item.id ? "right" : null;
    const there = here === "left" ? "right" : "left";
    const id = r[there+"Item"], title = r[there+"Title"];
    if (!here || !Object.hasOwn(relationKinds,r.kind) || !r.reason?.trim() || !id || !title || id === d.item.id) continue;
    if (found.has(id) && (r.kind !== "conflicts" || found.get(id)?.kind === "conflicts")) continue;
    const label = (text?:string) => text?.replace(/(?:来源|源)\s*([12])/g, (_,n) =>
      (n === "1" ? "left" : "right") === here ? "本文" : "关联帖");
    const quote = r[here+"Excerpt"] && r[there+"Excerpt"];
    // A reading suggestion alone is insufficient evidence of an agreement.
    const suggestion = r.kind === "related" && quote && r[there+"Point"];
    found.set(id,{id,title,kind:r.kind,reason:suggestion || label(r.reason),disputed:r.disputed,
      here:quote && r[here+"Excerpt"],there:quote,conditions:suggestion ? "" : label(r.conditions),
      uncertainty:suggestion ? "" : label(r.uncertainty)});
  }
  if (!found.size && !d.reading?.status) for (const p of d.related || []) {
    if (p.id && p.title && p.id !== d.item.id) found.set(p.id,{id:p.id,title:p.title,kind:"related",reason:""});
  }
  const byKind = new Map<string,Related[]>();
  for (const match of found.values()) {
    const bucket = byKind.get(match.kind) || [];
    bucket.push(match);
    byKind.set(match.kind,bucket);
  }
  return [...byKind.values()].sort((a,b) => Number(b[0].kind === "conflicts") - Number(a[0].kind === "conflicts"));
}

export const outcomes: Record<string,string> = {
  success:"成功", partial:"部分成功", failure:"失败", challenge:"质疑", unverified:"待验证", reference:"补充资料",
};
export function evidence(d: Detail) {
  const rows = (d.evidence || []).map(e => ({...e, practices:[]}));
  for (const p of d.practices || []) {
    const link = p.links?.find((l:any) => l.id === d.item.id);
    if (!link || !p.entry) continue;
    const related = link.evidenceId && rows.find(r => r.id === link.evidenceId);
    if (related) related.practices.push(p);
    else rows.push({id:p.id,author:p.author,claimId:link.claimId,outcome:p.entry.outcome,body:p.entry.summary || p.entry.title,
      practices:[p],usedVersion:link.usedVersion});
  }
  return rows;
}
