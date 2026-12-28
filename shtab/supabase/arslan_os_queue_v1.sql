create schema if not exists arslan_os_runtime;
revoke all on schema arslan_os_runtime from public, anon, authenticated;
grant usage on schema arslan_os_runtime to service_role;
create unique index if not exists arslan_os_profile_role_v1 on public.agent_profiles(owner_id,workspace_id,role) where public_config->>'system'='arslan_os_v1';
create unique index if not exists arslan_os_request_id_v1 on public.agent_runs(owner_id,workspace_id,(metadata->>'request_id')) where metadata->>'system'='arslan_os_v1';
insert into public.agent_profiles(owner_id,workspace_id,name,role,status,autonomy_level,monthly_limit,currency,public_config)
select w.owner_id,w.id,s.name,s.role,'waiting',1,0,w.currency,jsonb_build_object('system','arslan_os_v1','execution','on_demand','external_actions','not_granted','description',s.description)
from public.workspaces w cross join (values
 ('Продажи','sales','Проверка задач клиентов, подготовка предложений и факты продаж'),
 ('Маркетинг','marketing','Контент, стратегии, аналитика и проверка материалов'),
 ('Разработка','development','Реализация и проверка программных изменений'),
 ('Операции','operations','Проекты, документы, сроки и следующий шаг'),
 ('Исследования','research','Проверка источников, рынка и фактов'),
 ('Контроль качества','quality','Проверка результата по фактическим доказательствам')
) s(name,role,description)
where exists(select 1 from public.projects p where p.owner_id=w.owner_id and p.workspace_id=w.id)
on conflict (owner_id,workspace_id,role) where public_config->>'system'='arslan_os_v1' do nothing;

create or replace function public.arslan_os_enqueue_v1(p_agent_id uuid,p_task text,p_request_id uuid,p_project_id uuid default null)
returns uuid language plpgsql security invoker set search_path = '' as $$
declare a public.agent_profiles%rowtype; existing public.agent_runs%rowtype; new_id uuid; uid uuid:=auth.uid();
begin
 if uid is null or p_request_id is null or p_task is null or length(trim(p_task)) not between 3 and 4000 then raise exception 'Invalid task'; end if;
 select * into a from public.agent_profiles where id=p_agent_id and owner_id=uid and public_config->>'system'='arslan_os_v1' and status<>'disabled';
 if not found then raise exception 'Agent unavailable'; end if;
 if p_project_id is not null and not exists(select 1 from public.projects p where p.id=p_project_id and p.owner_id=uid and p.workspace_id=a.workspace_id) then raise exception 'Project unavailable'; end if;
 insert into public.agent_runs(owner_id,workspace_id,project_id,agent_id,task,status,cost,currency,requires_approval,metadata)
 values(uid,a.workspace_id,p_project_id,a.id,trim(p_task),'waiting',0,a.currency,false,jsonb_build_object('system','arslan_os_v1','request_id',p_request_id::text,'kind','task','role',a.role,'source','owner_ui','dry_run',false))
 on conflict (owner_id,workspace_id,(metadata->>'request_id')) where metadata->>'system'='arslan_os_v1' do nothing returning id into new_id;
 if new_id is not null then return new_id; end if;
 select * into existing from public.agent_runs where owner_id=uid and workspace_id=a.workspace_id and metadata->>'system'='arslan_os_v1' and metadata->>'request_id'=p_request_id::text;
 if not found or existing.agent_id<>a.id or existing.task<>trim(p_task) or existing.project_id is distinct from p_project_id then raise exception 'Request ID conflict'; end if;
 return existing.id;
end; $$;
revoke all on function public.arslan_os_enqueue_v1(uuid,text,uuid,uuid) from public, anon;
grant execute on function public.arslan_os_enqueue_v1(uuid,text,uuid,uuid) to authenticated;

create or replace function arslan_os_runtime.expire_v1() returns integer language plpgsql security invoker set search_path='' as $$
declare n integer;
begin
 update public.agent_runs set status='error', finished_at=now(),error_message='Истёк срок выполнения. Проверить фактический результат перед повтором.',metadata=metadata||jsonb_build_object('terminal_reason','lease_expired')
 where metadata->>'system'='arslan_os_v1' and status='working' and started_at < now()-interval '45 minutes';
 get diagnostics n=row_count;return n;
end;$$;

create or replace function arslan_os_runtime.claim_v1(p_dry_run boolean default false) returns table(run_id uuid,lease_token uuid,task_text text,agent_role text,project_id uuid,workspace_id uuid)
language plpgsql security invoker set search_path='' as $$
declare t uuid:=gen_random_uuid();rid uuid;
begin
 perform arslan_os_runtime.expire_v1();
 select r.id into rid from public.agent_runs r join public.agent_profiles a on a.id=r.agent_id and a.owner_id=r.owner_id and a.workspace_id=r.workspace_id
 join public.workspaces w on w.id=r.workspace_id and w.owner_id=r.owner_id
 where r.status='waiting' and r.metadata->>'system'='arslan_os_v1' and r.metadata->>'kind'='task'
 and coalesce(r.metadata->>'dry_run','false')=p_dry_run::text and a.public_config->>'system'='arslan_os_v1' and a.status<>'disabled'
 and (r.project_id is null or exists(select 1 from public.projects p where p.id=r.project_id and p.owner_id=r.owner_id and p.workspace_id=r.workspace_id))
 and not exists(select 1 from public.agent_runs x where x.agent_id=r.agent_id and x.status='working' and x.metadata->>'system'='arslan_os_v1')
 order by r.created_at,r.id limit 1 for update of r,a skip locked;
 if rid is null then return;end if;
 return query update public.agent_runs r set status='working',started_at=now(),metadata=r.metadata||jsonb_build_object('lease_token',t::text,'claimed_at',now(),'executor','arslan_os_dispatcher')
 where r.id=rid and r.status='waiting' returning r.id,t,r.task,(select a.role from public.agent_profiles a where a.id=r.agent_id),r.project_id,r.workspace_id;
end;$$;

create or replace function arslan_os_runtime.finish_v1(p_run_id uuid,p_lease_token uuid,p_status text,p_summary text,p_evidence jsonb default '{}'::jsonb) returns boolean language plpgsql security invoker set search_path='' as $$
declare n integer;
begin
 if p_status not in ('completed','error','approval') or p_summary is null or length(trim(p_summary)) not between 3 and 12000 or p_evidence is null or jsonb_typeof(p_evidence)<>'object' then raise exception 'Invalid result';end if;
 if p_status='completed' and p_evidence='{}'::jsonb then raise exception 'Evidence required';end if;
 update public.agent_runs set status=p_status,finished_at=now(),result_summary=left(p_summary,12000),error_message=case when p_status='error' then left(p_summary,2000) else null end,requires_approval=(p_status='approval'),metadata=(metadata-'lease_token')||jsonb_build_object('evidence',p_evidence,'finished_by','arslan_os_dispatcher')
 where id=p_run_id and status='working' and metadata->>'system'='arslan_os_v1' and metadata->>'lease_token'=p_lease_token::text;
 get diagnostics n=row_count;return n=1;
end;$$;
revoke all on all functions in schema arslan_os_runtime from public,anon,authenticated;
grant execute on all functions in schema arslan_os_runtime to service_role;