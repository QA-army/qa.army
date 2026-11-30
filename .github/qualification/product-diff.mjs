// SPDX-License-Identifier: MIT
// QA.army OSS installed-product acceptance. Run from a disposable local fixture only.
import assert from "node:assert/strict";
import { execFile, execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { basename, dirname, isAbsolute, join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as pause } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";

const installed=process.env.QA_ARMY_PRODUCT_RUNTIME??"/srv/qa-army";
const proof=process.env.QA_ARMY_PRODUCT_DIFF_PROOF??"/proof";
const api="http://127.0.0.1:8080";
const baseRevision="60055aba635d87588a9ad0561e8453213eb70596";
const headRevision="c2191522a44c284e47f803721b067fe99ff5e5e0";
const scope={workspaceId:"local",projectId:"workspace-product"};
const workspacePath="/v1/workspaces/"+scope.workspaceId;
const projectPath=workspacePath+"/projects/"+scope.projectId;
const workspaceUrl=api+"/workspace?workspace=local&project=workspace-product";
const regressionId="workspace-overview-"+headRevision.slice(0,12);
const factId="workspace-test-groups-"+headRevision.slice(0,12);
const sha=bytes=>createHash("sha256").update(bytes).digest("hex");
const req=createRequire(join(installed,"package.json"));
const {verifyReceiptBytes}=await import(pathToFileURL(join(installed,"packages/receipt/index.js")));
const execute=promisify(execFile);
const uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const hex64=/^[a-f0-9]{64}$/;
const expectedFiles=["local-browser-lease.txt","replay.webm","step-1-screenshot.png","step-1-transcript.txt"];
const putJson=(path,value)=>writeFile(path,JSON.stringify(value,null,2)+"\n",{mode:0o600});
await mkdir(proof,{recursive:true});

async function getRaw(path,method="GET",body,status=200){
  assert.ok(path.startsWith("/v1/")&&new URL(path,api).origin===api);
  const response=await fetch(api+path,{method,cache:"no-store",redirect:"error",signal:AbortSignal.timeout(10000),
    ...(body===undefined?{}:{headers:{"content-type":"application/json"},body:JSON.stringify(body)})});
  const bytes=Buffer.from(await response.arrayBuffer());
  assert.equal(response.status,status,method+" "+path+": "+response.status+" "+bytes.toString("utf8").slice(0,500));
  return {bytes,mediaType:response.headers.get("content-type")?.split(";")[0]};
}
const get=async(...args)=>JSON.parse((await getRaw(...args)).bytes);

function assertCandidate(candidate){
  assert.equal(candidate.revision,headRevision);
  assert.match(candidate.artifactDigest,hex64);
  assert.equal(candidate.previewUrl,api+"/");
}
function assertRunRow(row){
  assert.match(row.runId,uuid);assert.match(row.attemptId,uuid);
  assert.equal(row.runPath,projectPath+"/runs/"+row.runId);
}
function checkEvents(events,row){
  assert.ok(events.length>4);
  assert.deepEqual(events.map(event=>event.sequence),events.map((_,index)=>index+1));
  for(const event of events){
    assert.equal(event.runId,row.runId);
    assert.equal(event.attemptId,row.attemptId);
  }
  const ordered=["started","step","terminal","cleanup","receipt"];
  let last=-1;
  for(const eventType of ordered){
    assert.equal(events.filter(item=>item.type===eventType).length,1,eventType);
    const next=events.findIndex(item=>item.type===eventType);
    assert.ok(next>last,"Canonical event precedes its predecessor: "+eventType);
    last=next;
  }
}
async function readRun(row,candidate,wait){
  assertRunRow(row);
  let runRaw,run;
  const until=Date.now()+150000;
  do{
    runRaw=(await getRaw(row.runPath)).bytes;
    run=JSON.parse(runRaw);
    if(run.receiptState==="available")break;
    if(!wait||Date.now()>=until)throw new Error("Terminal receipt unavailable for "+row.runId);
    await pause(250);
  }while(true);
  assert.deepEqual([run.runId,run.attemptId,run.admission.testId,run.admission.testRevision],
    [row.runId,row.attemptId,row.testId,row.testRevision]);
  assert.equal(run.state,"passed",JSON.stringify(run.steps));
  assert.equal(run.evidenceState,"ready");
  assert.equal(run.replayState,"ready");
  assert.equal(run.cleanupState,"complete");
  assert.deepEqual(run.admission.candidate,candidate);
  const [receiptRaw,eventsRaw,testRaw]=await Promise.all([
    getRaw(row.runPath+"/receipt"),getRaw(row.runPath+"/events"),
    getRaw(projectPath+"/tests/"+row.testId+"/versions/"+row.testRevision)
  ]).then(results=>results.map(result=>result.bytes));
  const receipt=JSON.parse(receiptRaw),events=JSON.parse(eventsRaw),test=JSON.parse(testRaw);
  checkEvents(events,row);
  assert.deepEqual([receipt.runId,receipt.attemptId,receipt.verdict,receipt.cleanup],[row.runId,row.attemptId,"passed","complete"]);
  assert.deepEqual(receipt.admission,run.admission);
  assert.deepEqual(receipt.steps,run.steps);
  assert.deepEqual(receipt.evidence,run.evidence);
  assert.equal(test.steps.length,1);
  assert.equal(run.steps.length,1);
  assert.equal(test.steps[0].url,workspaceUrl);
  const expected=row.kind==="regression"?"Overview":"Test Groups";
  assert.equal(test.steps[0].expectedText,expected);
  assert.equal(run.steps[0].expected,expected);
  assert.equal(run.steps[0].status,"passed");
  assert.equal(run.steps[0].observed,"Expected text was visible.");
  assert.deepEqual(test.memoryRevisions,row.kind==="dynamic"?[{id:factId,revision:1}]:[]);
  assert.deepEqual(run.admission.memoryRevisions,test.memoryRevisions);
  assert.deepEqual(receipt.evidence.map(item=>item.file).sort(),expectedFiles);
  const media=new Map();
  for(const item of receipt.evidence){
    assert.equal(item.file,basename(item.file));
    assert.match(item.id,/^[A-Za-z0-9._-]+$/);
    const sourcePath=row.runPath+"/evidence/"+item.id;
    const {bytes,mediaType}=await getRaw(sourcePath);
    assert.equal(bytes.length,item.bytes);
    assert.equal(sha(bytes),item.sha256);
    if(item.kind==="screenshot"||item.kind==="video")assert.equal(mediaType,item.mediaType);
    if(item.kind==="video")assert.equal(new URL(run.replay.url,api).href,api+sourcePath);
    media.set(item.file,bytes);
  }
  const transcript=media.get("step-1-transcript.txt").toString("utf8");
  assert.match(transcript,/Observed URL \(query and fragment withheld\): http:\/\/127\.0\.0\.1:8080\/workspace/);
  assert.ok(!transcript.includes("?workspace="));
  assert.ok(transcript.includes(sha(workspaceUrl)));
  const lease=JSON.parse(media.get("local-browser-lease.txt"));
  assert.equal(lease.schema,"odr.receipt/v1");
  assert.match(lease.id,/^r_[0-9a-f]{16}$/);
  assert.equal(lease.route.provider,"local-chromium");
  assert.deepEqual(lease.closure,{method:"driver",status:"verified"});
  assert.equal(lease.route.usd_reserved,0);
  assert.equal(lease.usage.usd_estimate,0);
  assert.equal(lease.health.screenshots_ok,0);
  assert.doesNotMatch(JSON.stringify(lease),/devtools|ws:\/\/|cdpEndpoint|user-data-dir/i);
  const verified=verifyReceiptBytes(receipt,candidate,media);
  assert.deepEqual([verified.integrity,verified.artifacts],["verified",4]);
  return {runRaw,eventsRaw,receiptRaw,testRaw,media,summary:{
    ...row,candidate,verdict:run.state,cleanup:run.cleanupState,expected,observed:run.steps[0].observed,
    suppliedMemory:run.suppliedMemory??[],frozenMemory:test.memoryRevisions,eventTypes:events.map(event=>event.type),events:events.length,
    receiptSha256:sha(receiptRaw),runSha256:sha(runRaw),eventsSha256:sha(eventsRaw),testSha256:sha(testRaw),
    odr:{reservation:lease.id,closure:lease.closure,usd:lease.usage.usd_estimate},
    evidence:receipt.evidence.map(({id,file,kind,bytes,sha256})=>({id,file,kind,bytes,sha256}))
  }};
}
async function saveRun(row,review){
  const dir=join(proof,row.runId);
  await mkdir(join(dir,"evidence"),{recursive:true,mode:0o700});
  await Promise.all([
    writeFile(join(dir,"run.json"),review.runRaw,{mode:0o600}),
    writeFile(join(dir,"events.json"),review.eventsRaw,{mode:0o600}),
    writeFile(join(dir,"receipt.json"),review.receiptRaw,{mode:0o600}),
    writeFile(join(dir,"test.json"),review.testRaw,{mode:0o600}),
    ...[...review.media].map(([file,bytes])=>writeFile(join(dir,"evidence",file),bytes,{mode:0o600}))
  ]);
}
async function readback(){
  const summary=JSON.parse(await readFile(join(proof,"product-diff.json"),"utf8"));
  assertCandidate(summary.candidate);
  assert.equal(summary.baseRevision,baseRevision);
  assert.equal(summary.runs.length,2);
  const compared=[];
  for(const row of summary.runs){
    const review=await readRun(row,summary.candidate,false);
    for(const [name,bytes] of [["run.json",review.runRaw],["events.json",review.eventsRaw],["receipt.json",review.receiptRaw],["test.json",review.testRaw]])
      assert.deepEqual(await readFile(join(proof,row.runId,name)),bytes);
    for(const [file,bytes] of review.media)assert.deepEqual(await readFile(join(proof,row.runId,"evidence",file)),bytes);
    assert.deepEqual(review.summary,row);
    compared.push({runId:row.runId,attemptId:row.attemptId,identicalReceiptEventsTestAndMedia:true});
  }
  await putJson(join(proof,"readback.json"),{revision:headRevision,readAt:new Date().toISOString(),runs:compared});
  console.log(JSON.stringify({readback:compared}));
}

async function observeWorkspace(){
  const {chromium}=req("playwright");
  const browser=await chromium.launch({headless:true,chromiumSandbox:false});
  try{
    const context=await browser.newContext({viewport:{width:1440,height:900},deviceScaleFactor:1,serviceWorkers:"block"});
    await context.route("**/*",route=>{
      const request=route.request(),url=new URL(request.url());
      if(url.origin!==api||!["GET","HEAD"].includes(request.method()))return route.abort();
      return route.continue();
    });
    const page=await context.newPage();
    page.setDefaultTimeout(16000);
    const response=await page.goto(workspaceUrl,{waitUntil:"domcontentloaded"});
    assert.equal(response?.status(),200);
    assert.equal(page.url(),workspaceUrl);
    const main=page.getByRole("main");
    const regression=main.getByRole("link",{name:"Overview",exact:true});
    const dynamic=main.getByRole("heading",{name:"Test Groups",exact:true});
    await regression.waitFor();
    await dynamic.waitFor();
    await main.getByRole("navigation",{name:"Test Groups",exact:true}).getByRole("link",{name:"All Tests",exact:true}).waitFor();
    await main.getByRole("button",{name:"New group",exact:true}).waitFor();
    const stamp=new Date().toISOString();
    const samples=[];
    for(const [kind,locator,phrase] of [["regression",regression,"Overview"],["dynamic",dynamic,"Test Groups"]]){
      const sample=await locator.evaluate(node=>({text:node.innerText.trim(),outerHTML:node.outerHTML}));
      assert.equal(sample.text,phrase);
      samples.push({kind,source:{url:workspaceUrl,excerpt:sample.text,digest:sha(sample.text),observedAt:stamp},
        renderedNodeSha256:sha(sample.outerHTML),tag:kind==="regression"?"link":"heading"});
    }
    const assetPaths=await page.locator('script[type="module"][src],link[rel="stylesheet"][href]').evaluateAll(
      nodes=>nodes.map(node=>new URL(node.getAttribute("src")??node.getAttribute("href"),location.href).href));
    assert.ok(assetPaths.some(name=>name.endsWith(".js"))&&assetPaths.some(name=>name.endsWith(".css")));
    const assets=[];
    for(const value of assetPaths){
      const url=new URL(value);
      assert.equal(url.origin,api);
      assert.ok(url.pathname.startsWith("/assets/")&&!url.search&&!url.hash);
      const reply=await fetch(url,{cache:"no-store",redirect:"error",signal:AbortSignal.timeout(8000)});
      assert.ok(reply.ok);
      const bytes=Buffer.from(await reply.arrayBuffer());
      assets.push({path:url.pathname,bytes:bytes.length,sha256:sha(bytes)});
    }
    assets.unshift({path:"/index.html",bytes:(await response.body()).length,sha256:sha(await response.body())});
    await page.screenshot({path:join(proof,"workspace-observed.png"),animations:"disabled"});
    return {workspaceUrl,samples,servedAssets:assets};
  }finally{await browser.close();}
}
function git(cwd,args){
  try{
    return execFileSync("git",["-c","core.fsmonitor=false","-c","protocol.allow=never",...args],{
      cwd,timeout:15000,maxBuffer:4*1024*1024,stdio:["ignore","pipe","pipe"],
      env:{PATH:process.env.PATH,GIT_CONFIG_NOSYSTEM:"1",GIT_CONFIG_GLOBAL:"/dev/null",GIT_TERMINAL_PROMPT:"0",GIT_NO_LAZY_FETCH:"1"}
    });
  }catch(error){throw new Error("Local Git prerequisite failed ("+args[0]+"): "+(error.stderr?.toString("utf8").trim()||error.message));}
}
async function mcp(env,entry,tool,args={}){
  const child=spawn(process.execPath,[entry],{stdio:["pipe","pipe","pipe"],env});
  const exited=once(child,"exit");
  const deadline=setTimeout(()=>child.kill("SIGTERM"),35000);
  const replies=createInterface({input:child.stdout})[Symbol.asyncIterator]();
  const errorChunks=[];
  child.stderr.on("data",chunk=>{if(errorChunks.length<8)errorChunks.push(chunk);});
  const send=message=>child.stdin.write(JSON.stringify({jsonrpc:"2.0",...message})+"\n");
  async function ask(id,method,params){
    send({id,method,params});
    for(;;){
      const line=await replies.next();
      assert.ok(!line.done,"stdio MCP exited at "+method+" "+Buffer.concat(errorChunks).toString().slice(0,500));
      const response=JSON.parse(line.value);
      if(response.id!==id)continue;
      assert.ok(!response.error,JSON.stringify(response.error));
      return response.result;
    }
  }
  try{
    const init=await ask(1,"initialize",{protocolVersion:"2025-11-25",capabilities:{},clientInfo:{name:"qa-army-product-observer",version:"1.0.0"}});
    assert.equal(init.serverInfo.name,"qa-army-oss");
    send({method:"notifications/initialized"});
    const listed=await ask(2,"tools/list",{});
    assert.ok(listed.tools.some(item=>item.name===tool));
    const answer=await ask(3,"tools/call",{name:tool,arguments:args});
    assert.ok(!answer.isError,tool+" "+JSON.stringify(answer.content));
    assert.equal(answer.content[0]?.type,"text");
    return JSON.parse(answer.content[0].text);
  }finally{
    clearTimeout(deadline);
    child.stdin.end();
    child.kill("SIGTERM");
    await exited;
  }
}
async function seed(obs){
  const [sourceForTest,sourceForFact]=obs.samples.map(item=>item.source);
  const foundTests=await get(projectPath+"/tests");
  const chosenTest=foundTests.find(test=>test.id===regressionId&&test.revision===1);
  const testSource=chosenTest?.steps[0]?.source??sourceForTest;
  assert.deepEqual({...testSource,observedAt:sourceForTest.observedAt},sourceForTest);
  const step={id:"overview-link",label:"Read the Project Overview navigation",url:workspaceUrl,
    expectedText:sourceForTest.excerpt,source:testSource};
  const test={...scope,id:regressionId,revision:1,name:"Workspace Overview navigation",steps:[step],
    memoryRevisions:[],contextDigest:sha(JSON.stringify([step]))};
  if(chosenTest)assert.deepEqual(chosenTest,test);
  else assert.deepEqual(await get(projectPath+"/tests/"+test.id+"/versions/1","PUT",test),test);
  const eligible=await get(projectPath+"/memory/eligible-facts?id="+factId);
  const chosenFact=eligible.find(item=>item.id===factId&&item.revision===1);
  const factSource=chosenFact?.sources[0]??sourceForFact;
  assert.deepEqual({...factSource,observedAt:sourceForFact.observedAt},sourceForFact);
  const fact={...scope,id:factId,revision:1,state:"approved",text:"The QA.army Workspace Overview exposes the Test Groups heading.",sources:[factSource]};
  if(chosenFact)assert.deepEqual(chosenFact,fact);
  else assert.deepEqual(await get(projectPath+"/memory/"+fact.id+"/versions/1","PUT",fact),fact);
  return {test,fact};
}

async function admission(){
  const jobPath=process.env.QA_ARMY_PR_JOB;
  assert.ok(jobPath&&isAbsolute(jobPath),"Set QA_ARMY_PR_JOB=/job/job.json");
  const job=JSON.parse(await readFile(jobPath,"utf8"));
  assert.equal(job.pr,"QA-army/qa.army#7");
  assert.equal(job.repository,"/repo");
  assert.equal(job.baseRevision,baseRevision);
  assert.ok([job.candidate,job.coverage,job.contextDirectory].every(path=>typeof path==="string"&&path.startsWith("/job/")));
  assert.equal(git(job.repository,["rev-parse","HEAD"]).toString().trim(),headRevision);
  assert.equal(git(job.repository,["rev-parse",baseRevision]).toString().trim(),baseRevision);
  const version=git(job.repository,["--version"]).toString().trim();
  const patchPath=process.env.QA_ARMY_PRODUCT_DIFF_PATCH??join(dirname(jobPath),"change.patch");
  const packagePath=join(installed,"apps/cli");
  const cli=join(packagePath,"pr-diff.mjs"),stdio=join(packagePath,"local-mcp.mjs");
  for(const file of [cli,stdio])await readFile(file);
  const build=JSON.parse(await readFile(job.candidate,"utf8"));
  const {diffDigest,...candidate}=build;
  assertCandidate(candidate);
  const patch=await readFile(patchPath);
  assert.equal(sha(patch),diffDigest);
  const computed=git(job.repository,["diff","--binary","--no-ext-diff","--no-textconv",baseRevision,headRevision,"--"]);
  assert.deepEqual(computed,patch,"Prepared patch must equal the exact Git diff consumed by stdio");
  const changedUi=git(job.repository,["diff","--name-only","-z",baseRevision,headRevision,"--","apps/ui/src"])
    .toString("utf8").split("\0").filter(Boolean).sort();
  assert.ok(changedUi.includes("apps/ui/src/routes/ProjectPanel.svelte")&&changedUi.includes("apps/ui/src/routes/TestGroupPicker.svelte"));
  await mkdir(job.contextDirectory,{recursive:true,mode:0o700});
  await get(workspacePath,"PUT",{id:scope.workspaceId,name:"QA.army Local"});
  await get(projectPath,"PUT",{workspaceId:scope.workspaceId,id:scope.projectId,name:"QA.army Workspace",origin:api});
  const observed=await observeWorkspace();
  const {test,fact}=await seed(observed);
  const coverage={...scope,rules:[{paths:changedUi,tests:[{id:test.id,revision:1}],memory:[{id:fact.id,revision:1}]}]};
  await putJson(job.coverage,coverage);
  await putJson(join(proof,"inputs.json"),{git:version,job,build,patch:{path:patchPath,bytes:patch.length,sha256:diffDigest},coverage,test,fact,observed});
  const env={PATH:process.env.PATH,HOME:process.env.HOME,TMPDIR:process.env.TMPDIR,
    QA_ARMY_API:api,QA_ARMY_PR_JOB:jobPath};
  const cliArgs=[cli,"--pr",job.pr,"--diff",patchPath,"--coverage",job.coverage,"--candidate",job.candidate];
  const invoke=async args=>JSON.parse((await execute(process.execPath,args,{env,timeout:45000,maxBuffer:1024*1024})).stdout);
  const before=await get(projectPath+"/runs");
  const brief=await mcp(env,stdio,"inspect_current_diff");
  assert.equal(brief.pr,job.pr);
  assert.equal(brief.revision,headRevision);
  assert.ok(brief.changedFileCount>=changedUi.length&&brief.uncoveredFileCount===brief.changedFileCount-changedUi.length);
  assert.deepEqual(brief.tests,[{id:test.id,revision:1}]);
  assert.deepEqual(brief.approvedMemory,[{id:fact.id,revision:1,kind:"facts",text:fact.text}]);
  assert.deepEqual(await get(projectPath+"/runs"),before,"Inspection must not admit a Run");
  await putJson(join(proof,"mcp-inspected.json"),brief);
  const first=await mcp(env,stdio,"test_current_diff");
  assert.deepEqual([first.pr,first.revision,first.artifactDigest,first.diffDigest],[job.pr,headRevision,candidate.artifactDigest,diffDigest]);
  assert.deepEqual([first.changedFileCount,first.uncoveredFileCount],[brief.changedFileCount,brief.uncoveredFileCount]);
  assert.deepEqual(first.runs.map(row=>row.kind),["regression","dynamic"]);
  assert.equal(first.runs[0].testId,test.id);
  assert.match(first.runs[1].testId,/^pr-[a-f0-9]{64}$/);
  assert.notEqual(first.runs[0].runId,first.runs[1].runId);
  first.runs.forEach(assertRunRow);
  await putJson(join(proof,"mcp-admitted.json"),first);
  const cliDuplicate=await invoke(cliArgs);
  assert.deepEqual(cliDuplicate,first);
  const prepared=await invoke([...cliArgs,"--prepare",job.contextDirectory]);
  assert.deepEqual([prepared.workspaceId,prepared.projectId],[scope.workspaceId,scope.projectId]);
  assert.match(prepared.deliveryId,hex64);
  const context=await readFile(join(job.contextDirectory,prepared.deliveryId+".json"));
  assert.equal(sha(context),prepared.deliveryId);
  await writeFile(join(proof,"prepared-context.json"),context,{mode:0o600});
  const apiDuplicate=await get(projectPath+"/pr-diff-runs","POST",{deliveryId:prepared.deliveryId},202);
  assert.deepEqual(apiDuplicate,first);
  const runs=[];
  for(const row of first.runs){
    const review=await readRun(row,candidate,true);
    if(row.kind==="dynamic")assert.deepEqual(review.summary.suppliedMemory,[fact]);
    const throughMcp=await mcp(env,stdio,"read_diff_run",{runId:row.runId});
    assert.deepEqual(throughMcp,{runId:row.runId,attemptId:row.attemptId,state:"passed",receiptState:"available",
      runPath:row.runPath,receiptPath:row.runPath+"/receipt"});
    await saveRun(row,review);
    const instant=await readRun(row,candidate,false);
    assert.deepEqual(instant,review);
    await putJson(join(proof,row.runId,"mcp-read.json"),throughMcp);
    runs.push(review.summary);
  }
  const expectedIds=runs.map(row=>row.runId).sort();
  assert.deepEqual((await get(projectPath+"/runs")).map(row=>row.runId).sort(),expectedIds);
  assert.ok(before.every(row=>expectedIds.includes(row.runId)),"Fixture must only have this exact delivery");
  assert.equal(new Set(runs.map(row=>row.odr.reservation)).size,2);
  const proofSummary={baseRevision,candidate,pr:job.pr,workspaceUrl,scope,observedAt:new Date().toISOString(),
    git:version,patchSha256:diffDigest,deliveryId:prepared.deliveryId,coveragePaths:changedUi,
    changedFileCount:first.changedFileCount,uncoveredFileCount:first.uncoveredFileCount,
    mcpFirst:true,cliAndApiReusedSameRunAndAttempt:true,orderedEventsAndEvidenceRepeatedRead:true,distinctOdrClosures:true,runs};
  await putJson(join(proof,"product-diff.json"),proofSummary);
  console.log(JSON.stringify(proofSummary));
}
try{
  if(process.argv[2]==="--readback")await readback();
  else {assert.equal(process.argv.length,2);await admission();}
}catch(error){
  await putJson(join(proof,"failure.json"),{message:error.message,stack:error.stack});
  console.error(error);
  process.exitCode=1;
}
