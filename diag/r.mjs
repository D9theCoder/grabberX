import fs from "node:fs/promises"; import {join} from "node:path"; import os from "node:os";
const t=os.tmpdir(); console.log("node",process.version,t, await fs.realpath(t));
const base="C:\\$Recycle.Bin";
for (const u of await fs.readdir(base,{withFileTypes:true})) { console.log(u.name,u.isDirectory(),u.isSymbolicLink()); const d=join(base,u.name); const names=await fs.readdir(d).catch(e=>[e.message]); console.log(names);
 for (const n of names) if(n.startsWith("$I")){ const b=await fs.readFile(join(d,n)); console.log(b.length,b.readBigInt64LE(0),JSON.stringify(b.subarray(28,28+b.readUInt32LE(24)*2).toString("utf16le"))); const c=join(d,"$R"+n.slice(2)); const l=await fs.lstat(c); console.log("dir",l.isDirectory()); await fs.rename(c,join(t,"rtest")).then(()=>console.log("renamed"),e=>console.log(e.message)); } }
