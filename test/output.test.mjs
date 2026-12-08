import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,rm,writeFile} from "node:fs/promises";
import {join} from "node:path";
import {availableOutputs,readOutput} from "../dist/output.js";

test("attempt output resumes by sequence and reports gaps without reconstructing withheld lines",async()=>{
  const dir=await mkdtemp("/tmp/ex-output-test-");
  const call={id:1,attempt_id:"attempt",activity_id:"activity",capture:"full",position:0,state:"started"};
  const snapshot={version:1,attempt:"attempt",activity:"activity",run:"run",position:0,closed:false,
    rows:[{sequence:9,source:"stderr"},{sequence:10,source:"stdout",text:"ready"}]};
  const file=join(dir,"run.attempt.0.output.json");
  try{
    await writeFile(file,JSON.stringify(snapshot));
    assert.deepEqual([...await availableOutputs(dir,"run",[call])],[1]);
    const first=await readOutput(dir,"run",call,3);assert.equal(first.gap,true);
    assert.deepEqual(first.rows[0],{sequence:9,source:"stderr"});
    const resumed=await readOutput(dir,"run",call,9);assert.deepEqual(resumed.rows,[snapshot.rows[1]]);assert.equal(resumed.gap,false);
    assert.equal(await readOutput(dir,"run",{...call,capture:"metadata"},0),undefined);
    assert.equal(await readOutput(dir,"run",{...call,activity_id:"other"},0),undefined);
    await writeFile(file,JSON.stringify({...snapshot,rows:[snapshot.rows[1],snapshot.rows[0]]}));
    assert.equal(await readOutput(dir,"run",call,0),undefined);
  }finally{await rm(dir,{recursive:true,force:true})}
});
