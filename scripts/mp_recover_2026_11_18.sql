-- ============================================================
-- 恢复 2026-11-18 被误删的任务（全量保存竞态事故）
--
-- 来源：star_ledger 的 earn 流水（append-only，未随任务行一起删除）。
-- 能恢复：tid / 完成状态 / 开始与完成时间 / 奖励 / 事件 nonce。
-- 无法恢复：标题、科目、预计时长 —— 这些从未写进流水，故用「（待补标题）」占位。
--
-- 幂等：ON CONFLICT (plan_id, tid) DO NOTHING，重复执行不会产生重复任务。
-- 注意：只 INSERT 任务行，不写 star_ledger、不改 child_users.meta.stars
--       —— 积分当时已正确结算，这次只是把对应的任务实体补回来。
-- ============================================================

INSERT INTO public.task_items
  (plan_id, tid, owner_id, ord, status, started_at, finished_at, reward, title, subject, data)
VALUES
  -- ===== 2026-11-18 的计划 =====
  (
    '2941ed64-a507-4180-83bb-7cc294cd9770'::uuid,
    'tmwj6h5m79zjke7', 'wx:oUG33xYh1PVbi7g9e7Ian8-ICwUY',
    0, 'done', 1794989948533, 1794989949799, 1, '（待补标题）', '',
    jsonb_build_object(
      'kind','task','title','（待补标题）','detail','','subject','','category','学习',
      'reward',1,'icon','🌟','duration_min',30,'rest_after_min',0,'is_preset',0,
      'tid','tmwj6h5m79zjke7','status','done',
      'started_at',1794989948533,'finished_at',1794989949799,'last_finished_at',1794989949799,
      'timing_source','','goal_id',null,'done',1,'ord',0,
      'events', jsonb_build_array(
        jsonb_build_object('type','start','at',1794989948533,'nonce','mwluo4fp-e3205f'),
        jsonb_build_object('type','finish','at',1794989949799,'nonce','mwluo5ev-6zlpj8')
      )
    )
  ),
  (
    '2941ed64-a507-4180-83bb-7cc294cd9770'::uuid,
    'tmwluom0eno9mlf', 'wx:oUG33xYh1PVbi7g9e7Ian8-ICwUY',
    1, 'done', 1795003048387, 1795003052896, 1, '（待补标题）', '',
    jsonb_build_object(
      'kind','task','title','（待补标题）','detail','','subject','','category','学习',
      'reward',1,'icon','🌟','duration_min',30,'rest_after_min',0,'is_preset',0,
      'tid','tmwluom0eno9mlf','status','done',
      'started_at',1795003048387,'finished_at',1795003052896,'last_finished_at',1795003052896,
      'timing_source','','goal_id',null,'done',1,'ord',1,
      'events', jsonb_build_array(
        jsonb_build_object('type','start','at',1795003048387,'nonce','mwm2gwcj-wp2j2e'),
        jsonb_build_object('type','finish','at',1795003052896,'nonce','mwm2gzts-ppp56u')
      )
    )
  ),
  (
    '2941ed64-a507-4180-83bb-7cc294cd9770'::uuid,
    'tmwlupp9ycikoyo', 'wx:oUG33xYh1PVbi7g9e7Ian8-ICwUY',
    2, 'done', 1795003064916, 1795003065860, 1, '（待补标题）', '',
    jsonb_build_object(
      'kind','task','title','（待补标题）','detail','','subject','','category','学习',
      'reward',1,'icon','🌟','duration_min',30,'rest_after_min',0,'is_preset',0,
      'tid','tmwlupp9ycikoyo','status','done',
      'started_at',1795003064916,'finished_at',1795003065860,'last_finished_at',1795003065860,
      'timing_source','','goal_id',null,'done',1,'ord',2,
      'events', jsonb_build_array(
        jsonb_build_object('type','start','at',1795003064916,'nonce','mwm2h93o-5fodbs'),
        jsonb_build_object('type','finish','at',1795003065860,'nonce','mwm2h9tw-6ixrqv')
      )
    )
  ),
  (
    '2941ed64-a507-4180-83bb-7cc294cd9770'::uuid,
    'tmwluoz9gqb0zax', 'wx:oUG33xYh1PVbi7g9e7Ian8-ICwUY',
    3, 'done', 1795003157042, 1795003163297, 1, '（待补标题）', '',
    jsonb_build_object(
      'kind','task','title','（待补标题）','detail','','subject','','category','学习',
      'reward',1,'icon','🌟','duration_min',30,'rest_after_min',0,'is_preset',0,
      'tid','tmwluoz9gqb0zax','status','done',
      'started_at',1795003157042,'finished_at',1795003163297,'last_finished_at',1795003163297,
      'timing_source','','goal_id',null,'done',1,'ord',3,
      'events', jsonb_build_array(
        jsonb_build_object('type','start','at',1795003157042,'nonce','mwm2j86q-qnwltm'),
        jsonb_build_object('type','finish','at',1795003163297,'nonce','mwm2jd0h-tx5pm0')
      )
    )
  ),
  (
    '2941ed64-a507-4180-83bb-7cc294cd9770'::uuid,
    'tmwlupekwivrkgh', 'wx:oUG33xYh1PVbi7g9e7Ian8-ICwUY',
    4, 'done', 1795014185197, 1795014186093, 1, '（待补标题）', '',
    jsonb_build_object(
      'kind','task','title','（待补标题）','detail','','subject','','category','学习',
      'reward',1,'icon','🌟','duration_min',30,'rest_after_min',0,'is_preset',0,
      'tid','tmwlupekwivrkgh','status','done',
      'started_at',1795014185197,'finished_at',1795014186093,'last_finished_at',1795014186093,
      'timing_source','','goal_id',null,'done',1,'ord',4,
      'events', jsonb_build_array(
        jsonb_build_object('type','start','at',1795014185197,'nonce','mwm93lkd-nz194j'),
        jsonb_build_object('type','finish','at',1795014186093,'nonce','mwm93m99-rmeio8')
      )
    )
  ),

  -- ===== 2026-11-17 的计划（同样被这次竞态清空） =====
  (
    '1a9e0911-29db-4867-9bef-8946e580acde'::uuid,
    'tmwj687z9k3jgnc', 'wx:oUG33xYh1PVbi7g9e7Ian8-ICwUY',
    0, 'done', 1794920825977, 1795003177680, 1, '（待补标题）', '',
    jsonb_build_object(
      'kind','task','title','（待补标题）','detail','','subject','','category','学习',
      'reward',1,'icon','🌟','duration_min',30,'rest_after_min',0,'is_preset',0,
      'tid','tmwj687z9k3jgnc','status','done',
      'started_at',1794920825977,'finished_at',1795003177680,'last_finished_at',1795003177680,
      'timing_source','','goal_id',null,'done',1,'ord',0,
      'events', jsonb_build_array(
        jsonb_build_object('type','start','at',1794920825977,'nonce','mwkpil4p-erth3x'),
        jsonb_build_object('type','finish','at',1795003177680,'nonce','mwm2jo40-urv23p')
      )
    )
  )
ON CONFLICT (plan_id, tid) DO NOTHING;
