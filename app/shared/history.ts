/** Conversation history selection for answers (pure, unit-tested). */
import type {StoredTurn} from './protocol';
export const RECENT_CONTEXT_TURNS=3;
export const RECENT_PROJECT_GROUPS=5;
type Plan={kind:string;key:string}|undefined;
/**
 * Same-scope turns (as before) PLUS the last few turns of this provider regardless of scope,
 * so pronouns like “其中/这个/你刚才说的” can be resolved by the model. Original order, capped.
 */
export function selectHistoryTurns(turns:StoredTurn[],provider:'deepseek'|'codex'|undefined,plan:Plan,max=8,recent=RECENT_CONTEXT_TURNS):StoredTurn[]{
  const eligible=turns.filter(t=>t.status==='done'&&t.kind!=='translate'&&t.kind!=='vision'&&(!provider?!t.groupId:t.provider===provider));
  const scoped=eligible.filter(t=>!plan?!t.contextKind||t.contextKind==='general':(t.contextKind===plan.kind&&t.contextKey===plan.key));
  const pick=new Set([...scoped.slice(-max),...eligible.slice(-recent)]);
  return eligible.filter(t=>pick.has(t)).slice(-max);
}
/** Project ids referenced by the most recent of the last few answered question groups. */
export function recentProjectIds(turns:StoredTurn[],groups=RECENT_PROJECT_GROUPS):string[]{
  const seen:string[]=[];
  for(let i=turns.length-1;i>=0;i--){
    const t=turns[i];if(t.kind==='translate'||t.kind==='vision')continue;
    const g=t.groupId??t.id;if(!seen.includes(g)){if(seen.length>=groups)break;seen.push(g);}
    if(t.projectIds?.length)return t.projectIds.slice(0,2);
  }
  return [];
}
