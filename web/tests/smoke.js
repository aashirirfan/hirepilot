// Frontend smoke test: runs index.html + agent.js in jsdom against a mocked Supabase client. Run: npm run test:web
const {JSDOM}=require("jsdom");const fs=require("fs");
let html=fs.readFileSync(__dirname+"/../index.html","utf8");const agentJs=fs.readFileSync(__dirname+"/../agent.js","utf8");
const calls=[];
// Mock supabase-js: records every write; inserts with .select().single() echo the row back with an id.
const mock=`window.HP_CONFIG={SUPABASE_URL:"http://x",SUPABASE_ANON_KEY:"k"};
window.supabase={createClient(){const mk=t=>{let op="select",single=false,payload=null;const b={select(){return b},insert(r){op="insert";payload=r;calls.push([t,"insert",r]);return b},update(r){op="update";payload=r;calls.push([t,"update",r]);return b},upsert(r,o){op="upsert";payload=r;calls.push([t,"upsert",r,o]);return b},delete(){op="delete";calls.push([t,"delete"]);return b},
 eq(){return b},in(){return b},gt(){return b},gte(){return b},lte(){return b},lt(){return b},is(){return b},not(){return b},order(){return b},limit(){return b},maybeSingle(){single="maybe";return b},single(){single="one";return b},
 then(res){let data=op!=="select"&&!single?null:single==="maybe"?null:single==="one"?{id:"new-"+t,...(payload&&!Array.isArray(payload)?payload:{})}:op==="upsert"?payload:[];res({data,error:null,count:0})}};return b};
 return {from:mk,storage:{from:()=>({upload:async(p)=>{calls.push(["storage","upload",p]);return {data:{path:p},error:null}},createSignedUrl:async()=>({data:{signedUrl:"https://x"},error:null})})},
 functions:{invoke:async(n,o)=>{calls.push(["fn",n,o&&o.body]);const a=o&&o.body&&o.body.action;
  if(n==="agent")return {data:a==="status"?{gmail:null,gmail_ready:true,ai:true}:a==="send"?{ok:true}:a==="search"?{found:3,matched:2,added:2,good:1,sources:[]}:{},error:null};
  return {data:{text:"OUT",json:{score:77,why:"fit",missing:["SQL"],subject:"Application: Analyst",body:"Dear team"}},error:null}}},
 auth:{onAuthStateChange(cb){setTimeout(()=>cb("INITIAL_SESSION",{user:{id:"u1",email:"a@b.c"}}),5)},signOut:async()=>{}}}}};
// Minimal jsPDF stand-in so PDF generation runs without the CDN.
window.jspdf={jsPDF:class{constructor(){this.internal={pageSize:{getWidth:()=>595,getHeight:()=>842}};this.t=[]}setProperties(){}setFont(){}setFontSize(){}setDrawColor(){}line(){}addPage(){}splitTextToSize(s){return [s]}text(s){this.t.push(s)}output(){return new Blob([this.t.join("\\n")],{type:"application/pdf"})}}};`;
html=html.replace(/<script src="https:[^>]*><\/script>\n<script src="config.js"><\/script>\n<script src="agent.js"><\/script>/,()=>"<script>"+mock+"</script><script>"+agentJs+"</script>");
if(!html.includes("window.jspdf="))throw new Error("smoke test could not inline the scripts: index.html script tags changed");
const dom=new JSDOM(html,{runScripts:"dangerously",pretendToBeVisual:true,url:"http://localhost:3000/",beforeParse(w){w.calls=calls;w.crypto.randomUUID=()=>require("crypto").randomUUID();w.confirm=()=>true;w.alert=m=>calls.push(["alert",m]);w.URL.createObjectURL=()=>"blob:x";w.URL.revokeObjectURL=()=>{};w.HTMLAnchorElement.prototype.click=function(){calls.push(["download",this.download])};w.scrollTo=()=>{}}});
const w=dom.window,d=w.document,wait=ms=>new Promise(r=>setTimeout(r,ms));let fails=0;const ok=(c,m)=>{if(!c)fails++;console.log((c?"PASS ":"FAIL ")+m)};
const since=n=>calls.slice(n);
(async()=>{await wait(150);
 ok(d.body.classList.contains("in")&&/Welcome/.test(d.querySelector("main").textContent),"signed-in session loads dashboard from DB");
 ok(calls.some(c=>c[0]==="fn"&&c[1]==="agent"&&c[2].action==="status"),"server capabilities are fetched on start");
 w.go("Find Jobs");d.querySelector("#j_t").value="Analyst";d.querySelector("#j_c").value="Acme";d.querySelector("#j_x").value="SQL role";d.querySelector("#j_e").value="hr@acme.org";w.addJob();await wait(50);
 ok(calls.some(c=>c[0]==="jobs"&&c[1]==="insert"&&c[2].apply_email==="hr@acme.org")&&calls.some(c=>c[0]==="applications"&&c[1]==="insert"),"adding a job inserts jobs (with apply email) + applications");
 ok(w.eval("S.jobs[0].appId")==="new-applications","application id is kept for email applications");
 let n=calls.length;d.querySelector("#j_t").value="analyst";d.querySelector("#j_c").value="ACME";d.querySelector("#j_x").value="x";w.addJob();await wait(30);
 ok(since(n).some(c=>c[0]==="alert")&&!since(n).some(c=>c[0]==="jobs"),"duplicate vacancy blocked before any DB write");
 w.eval("S.profile.cv=\"my cv text\"");const jid=w.eval("S.jobs[0]").id;await w.score(jid,d.createElement("button"));await wait(50);
 ok(w.eval("S.jobs[0]").score===77&&calls.some(c=>c[0]==="jobs"&&c[1]==="update"&&c[2].score===77),"AI scoring goes via edge function and persists score");
 w.go("Application Tracker");w.up(jid,"status","Applied");await wait(50);
 ok(calls.some(c=>c[0]==="applications"&&c[1]==="update"&&c[2].status==="Applied"),"tracker status change persists");
 w.eval("S.jobs[0].cv=\"CVTEXT\"");await w.save();ok(calls.some(c=>c[0]==="cv_versions"&&c[1]==="insert"),"optimized CV saved as a cv_versions row");

 // Master CV
 w.go("Master CV");const nm=d.querySelector('[data-c="name"]');nm.value="Amina Raza";w.mset(nm);w.madd("experience");
 const t=d.querySelector('[data-s="experience"][data-k="title"]');t.value="M&E Officer";w.mset(t);const bl=d.querySelector('[data-s="experience"][data-k="bullets"]');bl.value="Led surveys\nTrained 40 staff";w.mset(bl);await w.save();
 ok(calls.some(c=>c[0]==="profiles"&&c[1]==="upsert"&&(c[2].master_cv?.contact||{}).name==="Amina Raza"),"master CV edits persist to profiles.master_cv");
 ok(/EXPERIENCE\nM&E Officer\n- Led surveys\n- Trained 40 staff/.test(w.masterText(w.eval("S.master"))),"master CV renders to text used by every AI prompt");
 ok(/CANDIDATE CV:\nAmina Raza/.test(w.eval("ctx()")),"AI context uses the master CV instead of the pasted CV");

 // Search settings
 w.go("Find Jobs");w.eval("JF.setup=true");w.jobs();d.querySelector("#sp_k").value="Monitoring\nEvaluation";d.querySelector("#so_rss").checked=true;d.querySelector("#sc_rss").value="https://rss.mustakbil.com/jobs-rss?c=162|Mustakbil";
 await w.saveSearch(d.createElement("button"));await wait(30);
 const up=calls.find(c=>c[0]==="job_sources"&&c[1]==="upsert");
 ok(up&&up[3].onConflict==="user_id,provider"&&up[2].find(r=>r.provider==="rss").config.feeds[0].name==="Mustakbil"&&up[2].find(r=>r.provider==="reliefweb").config.country_iso3==="PAK","search sources saved with parsed configs");
 ok(calls.some(c=>c[0]==="profiles"&&c[1]==="upsert"&&(c[2].search_prefs.keywords||[]).join()==="Monitoring,Evaluation"),"search preferences saved on the profile");
 await w.runSearchNow(d.createElement("button"));ok(calls.some(c=>c[0]==="fn"&&c[2]&&c[2].action==="search"),"Run search now calls the agent");

 // Apply -> email draft with PDF attachments
 // runSearchNow reloaded everything from the (empty) mock DB: put the job and master CV back.
 w.eval(`S.master=${JSON.stringify(w.eval("S.master"))}||{};S.master.contact={name:"Amina Raza"};S.master.summary="M&E specialist";
  S.jobs=[{id:${JSON.stringify(jid)},title:"Analyst",company:"Acme",desc:"SQL role",status:"To Apply",appId:"new-applications",cv:"Amina Raza\\nSUMMARY\\nx\\n=====NOTES=====\\nq",cover:"Dear team",applyEmail:"hr@acme.org",missing:[]}];
  SNAP.j[${JSON.stringify(jid)}]={job:JSON.stringify(jobRow(S.jobs[0])),app:JSON.stringify(appRow(S.jobs[0])),cv:S.jobs[0].cv,cover:"Dear team"};sel=${JSON.stringify(jid)}`);w.go("Apply");
 ok(!/=====NOTES/.test(d.querySelector("main").querySelector(".out").textContent),"tailored CV shown without the private notes section");
 n=calls.length;await w.aEmail(d.createElement("button"));await wait(30);
 const ins=since(n).find(c=>c[0]==="outbox"&&c[1]==="insert");
 ok(ins&&ins[2].to_email==="hr@acme.org"&&ins[2].application_id==="new-applications"&&ins[2].attachments.length===2&&!("status" in ins[2]),"email application is created as a draft with CV + cover letter PDFs attached");
 ok(since(n).filter(c=>c[0]==="storage").every(c=>c[2].startsWith("u1/gen-")),"generated PDFs are stored in the user's own folder");
 ok(w.eval("VIEWS")[w.eval("view")]==="Outbox","user is taken to the Outbox to review");

 // Outbox: approval flow
 n=calls.length;await w.oSend(w.eval("S.outbox[0].id"),d.createElement("button"));
 ok(!since(n).some(c=>c[0]==="fn"),"without Gmail connected nothing is sent");
 w.eval(`S.status.gmail="amina@gmail.com";S.outbox[0].status="draft"`);w.outbox();const oid=w.eval("S.outbox[0].id");d.querySelector("#os_"+oid).value="Edited subject";
 n=calls.length;await w.oSend(oid,d.createElement("button"));
 const seq=since(n).filter(c=>c[0]==="outbox"||c[0]==="fn").map(c=>c[0]==="fn"?"send":c[2].status);
 ok(seq.join(",")==="draft,approved,send","approve & send saves the edited text, approves it, then asks the server to send");
 ok(since(n).some(c=>c[0]==="outbox"&&c[2].subject==="Edited subject"),"edits made before approval are what gets approved");

 // Networking (oSend reloaded from the empty mock DB: re-seed the job)
 w.eval(`S.jobs=[{id:${JSON.stringify(jid)},title:"Analyst",company:"Acme",desc:"SQL role",status:"Applied",appId:"new-applications",missing:[]}];SNAP.j[${JSON.stringify(jid)}]={job:JSON.stringify(jobRow(S.jobs[0])),app:JSON.stringify(appRow(S.jobs[0]))};sel=${JSON.stringify(jid)}`);
 w.go("Networking");d.querySelector("#k_n").value="Sara Khan";d.querySelector("#k_u").value="javascript:alert(1)";n=calls.length;await w.addContact(d.createElement("button"));
 ok(!since(n).some(c=>c[0]==="contacts"),"unsafe LinkedIn URLs are rejected");
 d.querySelector("#k_u").value="https://www.linkedin.com/in/sara";await w.addContact(d.createElement("button"));
 ok(calls.some(c=>c[0]==="contacts"&&c[1]==="insert"&&c[2].name==="Sara Khan"),"contact saved");
 ok(/linkedin\.com\/search\/results\/people\/\?keywords=Acme%20recruiter/.test(d.querySelector("main").innerHTML),"LinkedIn people-search links are built for the job's company");

 // Alerts
 w.eval(`S.notes=[{id:"n1",kind:"interview",title:"Interview invitation",read:false,created_at:"2026-12-01T10:00:00Z"}]`);w.nav();
 ok(/Alerts<b>1<\/b>/.test(d.querySelector("nav").innerHTML),"unread alerts show a badge in the menu");
 await w.markRead(["n1"]);ok(calls.some(c=>c[0]==="notifications"&&c[1]==="update"&&c[2].read===true),"marking read persists");

 w.del(jid);await wait(50);ok(calls.some(c=>c[0]==="jobs"&&c[1]==="delete"),"deleting a job deletes from DB");
 w.eval("S.profile.name=\"Amina\"");await w.save();ok(calls.some(c=>c[0]==="profiles"&&c[1]==="upsert"&&c[2].full_name==="Amina"&&c[2].min_match===60),"profile edits upsert to profiles (with agent settings)");
 let bad=0;for(const v of w.eval("VIEWS").filter(v=>v[0]!=="|")){try{w.go(v);if(!d.querySelector("main h2"))throw new Error("no heading")}catch(e){bad++;ok(false,"view "+v+" threw "+e.message)}}ok(!bad,`all ${w.eval("VIEWS").filter(v=>v[0]!=="|").length} views render without errors`);
 console.log(`\nWEB: ${fails?fails+" failed":"all passed"}`);process.exit(fails?1:0)})();
