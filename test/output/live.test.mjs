import test from "node:test";
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {mkdtemp,mkdir,rm} from "node:fs/promises";
import {createServer} from "node:net";
import {once} from "node:events";
import {join} from "node:path";
import {setTimeout as sleep} from "node:timers/promises";
import puppeteer from "puppeteer-core";
import {query} from "../../dist/engine.js";

test("Firefox follows descriptor-labelled output during two real native attempts",{timeout:60000},async()=>{
 const fixture=process.env.CENTURION_HOST_TESTS,firefox=process.env.FIREFOX_BIN;
 assert.ok(fixture&&firefox,"Set CENTURION_HOST_TESTS and FIREFOX_BIN");
 const root=await mkdtemp("/tmp/ex-live-output-"),dir=join(root,"full"),socket=join(dir,"output.sock");
 const listener=createServer().listen(0,"127.0.0.1");await once(listener,"listening");const port=listener.address().port;
 await new Promise(resolve=>listener.close(resolve));
 const web=spawn(process.execPath,["dist/server.js"],{stdio:"ignore",env:{...process.env,PORT:String(port),EXPLORER_SOCKET:socket,EXPLORER_RECORDINGS_DIR:dir}});
 let browser,worker;
 try{
   browser=await puppeteer.launch({browser:"firefox",executablePath:firefox,headless:true});
   const page=await browser.newPage();await page.setViewport({width:1150,height:790});
   worker=spawn(fixture,["Centurion calls a granted Impulsor fixture and records its terminal receipt"],{env:{...process.env,CENTURION_OUTPUT_LIVE_FIXTURE:"1",CENTURION_PLAYBACK_FIXTURE:root},stdio:"ignore"});
   const done=once(worker,"exit");
   let run,logs;
   const origin="http://127.0.0.1:"+port;
   for(let i=0;i<500&&!run;i++){
     run=(await query(socket,"local","run.list",{status:"all"}).catch(()=>({runs:[]}))).runs[0];
     if(!run)await sleep(25);
   }
   assert.ok(run,"fixture advertised its run");logs=origin+"/runs/"+run.id+"/logs";
   let firstHref;
   for(let i=0;i<150&&!firstHref;i++){
     await page.goto(logs);firstHref=await page.$eval('a[href*="/output/"]',a=>a.href).catch(()=>null);
     if(!firstHref)await sleep(25);
   }
   assert.ok(firstHref,"first attempt advertised released output");await page.goto(firstHref);
   await page.waitForFunction(()=>document.querySelector("#output-lines")?.textContent.includes("stdout  Checking build output"));
   assert.match(await page.$eval("#output-state",node=>node.textContent),/Following/);
   await page.waitForFunction(()=>document.querySelector("#output-lines")?.textContent.includes("stderr  Missing report"));
   if(process.env.EXPLORER_SCREENSHOT_DIR){
     await mkdir(process.env.EXPLORER_SCREENSHOT_DIR,{recursive:true});await page.screenshot({path:join(process.env.EXPLORER_SCREENSHOT_DIR,"process-output.png")});
   }
   let second;
   for(let i=0;i<100&&!second;i++){
     await page.goto(logs);second=await page.$$eval('a[href*="/output/"]',(links,first)=>links.map(a=>a.href).find(url=>url!==first),firstHref);
     if(!second)await sleep(30);
   }
   assert.ok(second);await page.goto(second);
   await page.waitForFunction(()=>document.querySelector("#output-lines")?.textContent.includes("stdout  Checking build output"));
   assert.doesNotMatch(await page.$eval("#output-lines",node=>node.textContent),/Missing report/);
   assert.equal((await done)[0],0);
 }finally{if(worker?.exitCode===null)worker.kill();await browser?.close();const stop=once(web,"exit");web.kill();await stop;await rm(root,{recursive:true,force:true});}
});
