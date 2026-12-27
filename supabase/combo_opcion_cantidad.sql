-- Cada opción de mezclador lleva su propia cantidad por combo.
-- Ej.: COMBO VODKA = pomelo x1, o Sprite 990 x2, o Sprite 2L x1 (pedido de cristian 2026-12-26).
alter table public.pos_combo_opcion
  add column if not exists cantidad integer not null default 1 check (cantidad between 1 and 20);

create or replace function public.pos_combo_linea_stock(p_combo uuid, p_grupo text, p_producto uuid)
returns integer language sql stable security definer set search_path to '' as $$
  select case
    when exists (select 1 from public.pos_combo_opcion o
                 where o.combo_id = p_combo and o.grupo = p_grupo and o.reemplaza_id = p_producto)
    then (select coalesce(sum(floor(greatest(coalesce(public.pos_planilla_stock(pl), 0), 0)::numeric / o.cantidad)), 0)::integer
          from public.pos_combo_opcion o
          left join public.pos_planilla pl on pl.producto_id = o.producto_id and pl.grupo = p_grupo
          where o.combo_id = p_combo and o.grupo = p_grupo and o.reemplaza_id = p_producto)
    else (select greatest(coalesce(public.pos_planilla_stock(pl), 0), 0)
          from (select 1) x
          left join public.pos_planilla pl on pl.producto_id = p_producto and pl.grupo = p_grupo)
  end
$$;
revoke all on function public.pos_combo_linea_stock(uuid, text, uuid) from public, anon, authenticated;

create or replace function public.pos_planilla_descontar()
returns trigger language plpgsql security definer set search_path to '' as $$
declare
  v_venta uuid; v_grupo text; v_stock integer; v_plan jsonb; v_falta integer; v_toma integer;
  r record; s record; o record;
begin
  for v_venta in select distinct venta_id from nuevas loop
    select c.grupo_stock into v_grupo
    from public.pos_ventas v
    join public.pos_turnos t on t.id = v.turno_id
    join public.pos_cajas c on c.id = t.caja_id
    where v.id = v_venta;

    if v_grupo is null or not public.pos_planilla_activa(v_grupo) then
      continue;
    end if;

    v_plan := '{}'::jsonb;

    for r in
      with lineas as (
        select producto_id, sum(cantidad)::integer as cant from nuevas where venta_id = v_venta group by 1
      ), req as (
        select l.producto_id, l.cant from lineas l
        join public.productos p on p.id = l.producto_id where p.en_planilla
        union all
        select rc.producto_id, l.cant * rc.cantidad from lineas l
        join public.pos_combo_receta rc on rc.combo_id = l.producto_id
        where not exists (select 1 from public.pos_combo_opcion op
                          where op.combo_id = rc.combo_id and op.grupo = v_grupo
                            and op.reemplaza_id = rc.producto_id)
      )
      select producto_id, sum(cant)::integer as cant from req group by 1
    loop
      v_plan := v_plan || jsonb_build_object(r.producto_id::text, r.cant);
    end loop;

    for s in
      with lineas as (
        select producto_id, sum(cantidad)::integer as cant from nuevas where venta_id = v_venta group by 1
      )
      select rc.combo_id, rc.producto_id as reemplaza_id, sum(l.cant * rc.cantidad)::integer as cant
      from lineas l
      join public.pos_combo_receta rc on rc.combo_id = l.producto_id
      where exists (select 1 from public.pos_combo_opcion op
                    where op.combo_id = rc.combo_id and op.grupo = v_grupo
                      and op.reemplaza_id = rc.producto_id)
      group by 1, 2
    loop
      insert into public.pos_planilla (grupo, producto_id)
      select v_grupo, op.producto_id from public.pos_combo_opcion op
      where op.combo_id = s.combo_id and op.grupo = v_grupo and op.reemplaza_id = s.reemplaza_id
      on conflict do nothing;

      perform 1 from public.pos_planilla pl
      where pl.grupo = v_grupo and pl.producto_id in (
        select op.producto_id from public.pos_combo_opcion op
        where op.combo_id = s.combo_id and op.grupo = v_grupo and op.reemplaza_id = s.reemplaza_id)
      order by pl.producto_id
      for update;

      -- v_falta = combos (unidades de receta) que faltan cubrir; cada opción gasta su cantidad por combo
      v_falta := s.cant;
      for o in
        select op.producto_id, op.cantidad, public.pos_planilla_stock(pl) as stock
        from public.pos_combo_opcion op
        join public.pos_planilla pl on pl.producto_id = op.producto_id and pl.grupo = v_grupo
        where op.combo_id = s.combo_id and op.grupo = v_grupo and op.reemplaza_id = s.reemplaza_id
        order by op.orden
      loop
        exit when v_falta <= 0;
        v_toma := least(v_falta, floor(greatest(o.stock - coalesce((v_plan->>o.producto_id::text)::integer, 0), 0)::numeric / o.cantidad)::integer);
        if v_toma > 0 then
          v_plan := v_plan || jsonb_build_object(o.producto_id::text,
                      coalesce((v_plan->>o.producto_id::text)::integer, 0) + v_toma * o.cantidad);
          v_falta := v_falta - v_toma;
        end if;
      end loop;

      if v_falta > 0 then
        raise exception 'Sin stock de mezclador (%). Pide una entrega antes de vender.',
          (select string_agg(pr.nombre, ' / ' order by op.orden)
           from public.pos_combo_opcion op join public.productos pr on pr.id = op.producto_id
           where op.combo_id = s.combo_id and op.grupo = v_grupo and op.reemplaza_id = s.reemplaza_id);
      end if;
    end loop;

    for r in
      select (e.key)::uuid as producto_id, (e.value)::integer as cant, pr.nombre
      from jsonb_each_text(v_plan) e
      join public.productos pr on pr.id = (e.key)::uuid
      where (e.value)::integer > 0
      order by (e.key)::uuid
    loop
      insert into public.pos_planilla (grupo, producto_id) values (v_grupo, r.producto_id)
      on conflict do nothing;

      select public.pos_planilla_stock(pl) into v_stock
      from public.pos_planilla pl
      where pl.grupo = v_grupo and pl.producto_id = r.producto_id
      for update;

      if v_stock < r.cant then
        raise exception 'Sin stock de % (quedan %). Pide una entrega antes de vender.',
          r.nombre, greatest(v_stock, 0);
      end if;

      update public.pos_planilla
      set vendido = vendido + r.cant, actualizado_en = clock_timestamp()
      where grupo = v_grupo and producto_id = r.producto_id;

      insert into public.pos_planilla_movimientos (venta_id, grupo, producto_id, cantidad)
      values (v_venta, v_grupo, r.producto_id, r.cant)
      on conflict (venta_id, producto_id)
      do update set cantidad = public.pos_planilla_movimientos.cantidad + excluded.cantidad;
    end loop;
  end loop;
  return null;
end $$;

update public.pos_combo_opcion o set cantidad = 2
from public.productos p, public.productos co
where p.id = o.producto_id and co.id = o.combo_id
  and co.nombre = 'COMBO VODKA' and p.nombre = 'SPRITE 990ML';
