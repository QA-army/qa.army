import {describe,it,expect,vi} from 'vitest';
import {runCli} from '../src/cli.js';
describe('Daily memory command adapters',()=>{
 it('reads a Project set and preserves explicit revisioned answers',async()=>{
 const request=vi.fn<typeof fetch>(async()=>new Response(JSON.stringify({questions:[],answers:[]})));
 const io={out:vi.fn(),error:vi.fn()};const env={QA_ARMY_ACCESS_TOKEN:'fixture-token'};const project='prj_'+'a'.repeat(32);
 expect(await runCli(['memories','questions','--project',project],env,io,request)).toBe(0);
 expect(String(request.mock.calls[0]![0])).toContain(`/v1/projects/${project}/memory/clarifications`);
 const answer={day:'2026-10-06',question_id:'mq_'+'b'.repeat(32),revision:0,choice:2,skipped:false,elaboration:'Preserve the cart'};
 expect(await runCli(['memories','answer','--project',project,'--input',JSON.stringify(answer)],env,io,request)).toBe(0);
 expect(JSON.parse(String(request.mock.calls[1]![1]?.body))).toEqual(answer);
 expect(await runCli(['memories','questions','--project','invalid'],env,io,request)).toBe(1);
 expect(request).toHaveBeenCalledTimes(2);
 });

 it('supports System of Record memory subcommands, layer filter, and owner-only prs amend-intent',async()=>{
  const request=vi.fn<typeof fetch>(async(url,init)=>{
   const u=String(url);
   if(u.endsWith('/memory')){
    return new Response(JSON.stringify({
     records:[
      {id:'mem_'+'1'.repeat(32),title:'Business rule',intent_layer:'BUSINESS_INTENT'},
      {id:'mem_'+'2'.repeat(32),title:'Selector note',intent_layer:'TECHNICAL_INTENT'},
     ],
    }));
   }
   if(u.endsWith('/amend-intent') && String(init?.headers && (init.headers as Record<string,string>)['idempotency-key'])==='forbidden-key'){
    return new Response(JSON.stringify({title:'Forbidden',detail:'Only a Workspace owner can sign an Intent Amendment'}),{status:403});
   }
   return new Response(JSON.stringify({ok:true,amendment_id:'iam_'+'a'.repeat(32),status:'PASSED'}));
  });
  const io={out:vi.fn(),error:vi.fn()};const env={QA_ARMY_ACCESS_TOKEN:'fixture-token'};
  const project='prj_'+'a'.repeat(32);const prv='prv_'+'b'.repeat(32);

  expect(await runCli(['memories','list','--project',project,'--layer','business'],env,io,request)).toBe(0);
  const filtered=JSON.parse(String(io.out.mock.calls.at(-1)![0]));
  expect(filtered.records).toHaveLength(1);
  expect(filtered.records[0].title).toBe('Business rule');

  expect(await runCli(['memories','code-map','--project',project],env,io,request)).toBe(0);
  expect(await runCli(['memories','sla','--project',project],env,io,request)).toBe(0);
  expect(await runCli(['memories','sla-update','--project',project,'--input',JSON.stringify({target_screen_coverage_pct:85,target_transition_coverage_pct:80,freshness_window_hours:72,block_pr_on_sla_breach:true})],env,io,request)).toBe(0);
  expect(await runCli(['memories','refresh-summary','--project',project],env,io,request)).toBe(0);
  expect(await runCli(['memories','ingest-signal','--project',project,'--request-key','sig-key-001','--input',JSON.stringify({source_provider:'POSTHOG',external_id:'drop-1',title:'Drop',content:'Users exited step 2',detected_drift:true})],env,io,request)).toBe(0);
  expect(String(request.mock.calls.at(-1)![0])).toContain(`/v1/projects/${project}/memory/signals`);
  expect((request.mock.calls.at(-1)![1]?.headers as Record<string,string>)['idempotency-key']).toBe('sig-key-001');

  const amendBody=JSON.stringify({head_sha:'a'.repeat(40),decision:'AMEND_INTENT',rationale:'Owner confirmed checkout change.'});
  expect(await runCli(['prs','amend-intent','--verification',prv,'--request-key','forbidden-key','--input',amendBody],env,io,request)).toBe(1);
  expect(String(io.error.mock.calls.at(-1)?.[0])).toMatch(/403|owner/);

  expect(await runCli(['prs','amend-intent','--verification',prv,'--request-key','amend-key-001','--input',amendBody],env,io,request)).toBe(0);
  expect(String(request.mock.calls.at(-1)![0])).toBe(`https://api.qa.army/v1/pr-verifications/${prv}/amend-intent`);
  expect((request.mock.calls.at(-1)![1]?.headers as Record<string,string>)['idempotency-key']).toBe('amend-key-001');
 });
});
