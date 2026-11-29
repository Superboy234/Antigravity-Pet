const fs=require('node:fs'),path=require('node:path');
const file=path.resolve(process.argv[2]),report=JSON.parse(fs.readFileSync(file,'utf8'));
const mean=a=>a.length?a.reduce((x,y)=>x+y,0)/a.length:null;
const percentile=(a,p)=>a.length?[...a].sort((a,b)=>a-b)[Math.min(a.length-1,Math.ceil(a.length*p)-1)]:null;
const round=x=>x===null?null:Math.round(x*1000)/1000;
const sumMemory=(processes,key)=>processes.every(m=>Number.isFinite(m.memory[key]))?processes.reduce((n,m)=>n+m.memory[key],0)/1024:null;
const phases=report.phases.map(phase=>{
 const cpu=phase.samples.map(s=>s.processes.reduce((n,m)=>n+m.cpuPercent,0));
 const working=phase.samples.map(s=>sumMemory(s.processes,'workingSetSize')).filter(n=>n!==null);
 const privateBytes=phase.samples.map(s=>sumMemory(s.processes,'privateBytes')).filter(n=>n!==null);
 const paint=phase.renderer.paintMs;
 return {phase:phase.phase,durationMs:phase.durationMs,electronProcessTreeMeanCpuPercent:round(mean(cpu)),
  electronProcessTreeP95CpuPercent:round(percentile(cpu,.95)),sumWorkingSetMeanMiB:round(mean(working)),
  sumWorkingSetPeakMiB:round(percentile(working,1)),sumPrivateBytesMeanMiB:round(mean(privateBytes)),
  sumPrivateBytesPeakMiB:round(percentile(privateBytes,1)),framesPainted:phase.renderer.frames,
  rendererCallbacks:phase.renderer.callbacks??phase.renderer.callbackMs?.length??null,
  rendererCallbackP95Ms:round(percentile(phase.renderer.callbackMs??[],.95)),canvasDrawMeanMs:round(mean(paint)),
  canvasDrawP95Ms:round(percentile(paint,.95)),atlasRequests:phase.atlasRequests??null,
  stateCommits:phase.stateCommits??null,hoverSamples:phase.hoverSamples??null,dragSamples:phase.dragSamples??null,
  observedStateFileChangeEvents:phase.observedStateFileChangeEvents};
});
const startup=report.startup?{counters:report.startup.counters,
 sumWorkingSetMiB:round(sumMemory(report.startup.processes,'workingSetSize')),
 sumPrivateBytesMiB:round(sumMemory(report.startup.processes,'privateBytes'))}:undefined;
const summary={at:report.at,scaleFactor:report.scaleFactor,scope:report.scope,seconds:report.seconds,startup,totals:report.totals,
 notes:['CPU uses raw Electron app.getAppMetrics percentCPUUsage for this app.','Summed working sets include shared pages. Windows private bytes measure private allocation.','Renderer callbacks and Canvas submission timing exclude display/compositor completion.','State commits count app writes; fs.watch can coalesce external notifications.','Dragging, live work, long runs and release limits remain pending.'],phases};
const target=path.join(path.dirname(file),'resource-summary.json');fs.writeFileSync(target,JSON.stringify(summary,null,2)+'\n');console.log(JSON.stringify(summary));
