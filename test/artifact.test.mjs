import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {mkdtemp,rm,symlink,writeFile,unlink} from "node:fs/promises";
import {join} from "node:path";
import test from "node:test";
import {artifacts,retainedBytes} from "../dist/artifact.js";

test("downloads only published bytes from an authorized full receipt",async()=>{
  const dir=await mkdtemp("/tmp/explorer-artifacts-");
  try{
    const bytes=Buffer.from("red\n"),digest=createHash("sha256").update(bytes).digest("hex");
    const item={name:"NOTES.md",sha256:digest,size_bytes:bytes.length};
    const call={capability:"session.run",capability_version:1,implementation:"docker-codex-interactive",capture:"full",state:"finished",
      output:{artifacts_v1:[item],outcome:"completed",implementation:"docker-codex-interactive"}};
    assert.deepEqual(artifacts(call),[item]);
    assert.deepEqual(artifacts({...call,capture:"pruned"}),[]);
    assert.deepEqual(artifacts({...call,implementation:"unknown"}),[]);
    assert.deepEqual(artifacts({...call,output:{...call.output,artifacts_v1:[{...item,name:"../other"}]}}),[]);
    const path=join(dir,"artifact-"+digest);
    await writeFile(path,bytes);assert.deepEqual(await retainedBytes(dir,item),bytes);
    await writeFile(path,"bad\n");assert.equal(await retainedBytes(dir,item),undefined);
    await unlink(path);await symlink("other",path);await writeFile(join(dir,"other"),bytes);
    await assert.rejects(retainedBytes(dir,item));await unlink(path);await assert.rejects(retainedBytes(dir,item));
  }finally{await rm(dir,{recursive:true,force:true})}
});
