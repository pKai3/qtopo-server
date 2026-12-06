export function createAccountAutosave({write,status=()=>{},delay=650}){
  const entries=new Map();
  const entry=key=>{if(!entries.has(key))entries.set(key,{});return entries.get(key);};
  function schedule(key,value){
    const job=entry(key);
    if(!job.blocked&&job.saved===value&&!job.running&&!job.pending)return;
    if(job.pending===value)return;
    job.pending=value;status(key,job.blocked||'Saving to your account…',!!job.blocked);
    clearTimeout(job.timer);
    if(!job.blocked)job.timer=setTimeout(()=>void run(key,job),delay);
  }
  async function run(key,job){
    clearTimeout(job.timer);
    if(job.running||!job.pending||job.blocked)return;
    const value=job.pending;job.pending=null;job.running=true;
    try{
      await write(key,JSON.parse(value));job.saved=value;
      if(!job.pending||job.pending===value){job.pending=null;status(key,'Saved to your account');}
    }catch(error){
      job.pending??=value;
      status(key,`Not synced: ${error.message}`,true);
      if(error.status&&error.status<500&&error.status!==429)job.blocked=`Not synced: ${error.message}`;
      else job.timer=setTimeout(()=>void run(key,job),5000);
      return;
    }finally{job.running=false;}
    if(job.pending)void run(key,job);
  }
  return {schedule,flush(){for(const [key,job] of entries)void run(key,job);},
    pending:key=>(key===undefined?[...entries.values()]:[entries.get(key)]).some(job=>job?.pending||job?.running),
    markSaved(key,value){
      const job=entry(key);
      if(!job.pending&&!job.running)job.saved=value;
    },
    has:key=>entries.has(key)};
}

// Read a newer account library only when no local profile write can race it.
// A refresh arriving mid-write is retried after that write settles. Failed
// revision conflicts keep the local pending edit, including its export path.
export function createAccountProfileRefresh({current,busy,read,apply}){
  let requested=false,running=false;
  async function resume(){
    if(!requested||running||busy())return;
    const base=current();
    if(!base)return;
    requested=false;running=true;
    try{
      const value=await read(base.username);
      const now=current();
      if(!now||now.username!==base.username)return;
      if(busy()||now.revision!==base.revision){requested=true;return;}
      if(Number.isSafeInteger(value.revision)&&value.revision>=0&&(now.revision===null||value.revision>now.revision))apply(value);
    }catch{/* A background refresh must not clear usable profiles on failure. */}
    finally{
      running=false;
      if(requested&&!busy())void resume();
    }
  }
  return {refresh(){requested=true;return resume();},resume};
}
