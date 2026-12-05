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
    pending:()=>[...entries.values()].some(job=>job.pending||job.running),
    has:key=>entries.has(key)};
}
