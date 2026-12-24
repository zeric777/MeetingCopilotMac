export type PinyinDictionary=Record<string,{w:string;f:number}[]>;
export type PinyinCandidate={text:string;consumed:number};
/** Bounded local word lookup. No network, sentence model, learning or user-history reads. */
export class PinyinLexicon {
 private keys:string[];
 constructor(private dict:PinyinDictionary){this.keys=Object.keys(dict).sort();}
 lookup(raw:string):PinyinCandidate[]{
  const q=raw.toLowerCase().replace(/[' ]/g,'');if(!/^[a-z]{1,64}$/.test(q))return [];
  let used=q.length;let matches=this.dict[q];
  if(!matches){
   // Prefer whole words from an entered prefix, then consume the longest available phrase.
   let low=0,high=this.keys.length;while(low<high){const mid=(low+high)>>>1;if(this.keys[mid]<q)low=mid+1;else high=mid;}
   const prefix: {w:string;f:number}[]=[];
   for(let i=low;i<this.keys.length&&i<low+48&&this.keys[i].startsWith(q);i++)prefix.push(...this.dict[this.keys[i]].slice(0,32));
   if(prefix.length)matches=prefix;
   else for(used=q.length-1;used>0;used--)if(this.dict[q.slice(0,used)]){matches=this.dict[q.slice(0,used)];break;}
  }
  if(!matches)return [];
  // Convert normalized consumption back to the actual buffer offset (apostrophes are separators).
  let consumed=0,letters=0;for(const ch of raw){if(letters>=used)break;consumed++;if(/[a-z]/i.test(ch))letters++;}
  return [...new Map(matches.slice().sort((a,b)=>b.f-a.f).map(x=>[x.w,{text:x.w,consumed}])).values()].slice(0,45);
 }
}
export function replacePinyin(text:string,start:number,end:number,candidate:PinyinCandidate){
 const consumed=Math.min(end-start,candidate.consumed);return {text:text.slice(0,start)+candidate.text+text.slice(start+consumed),caret:start+candidate.text.length,remainingStart:start+candidate.text.length,remainingEnd:end+candidate.text.length-consumed};
}
