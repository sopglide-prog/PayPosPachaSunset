-- PayPos Pacha Sunset · Mezclador con reemplazos por barra
-- Ej.: el COMBO VODKA sale primero con SIMBA POMELO; cuando se acaba, sigue con SPRITE 990ML.
-- Si la caja solo tiene SPRITE 990ML, igual deja vender el combo.
-- Si un combo no tiene opciones en esa barra, funciona igual que antes.

create table if not exists public.pos_combo_opcion (
  combo_id uuid not null references public.productos(id) on delete cascade,
  grupo text not null,
  reemplaza_id uuid not null references public.productos(id) on delete cascade, -- producto de la receta
  producto_id uuid not null references public.productos(id) on delete cascade,  -- lo que puede salir
  orden integer not null,
  primary key (combo_id, grupo, reemplaza_id, producto_id)
);
alter table public.pos_combo_opcion enable row level security;

-- Stock que hay para una línea de receta en una barra (suma de sus opciones)
create or replace function public.pos_combo_linea_stock(p_combo uuid, p_grupo text, p_producto uuid)
returns integer language sql stable security definer set search_path to '' as $$
  select case
    when exists (select 1 from public.pos_combo_opcion o
                 where o.combo_id = p_combo and o.grupo = p_grupo and o.reemplaza_id = p_producto)
    then (select coalesce(sum(greatest(coalesce(public.pos_planilla_stock(pl), 0), 0)), 0)::integer
          from public.pos_combo_opcion o
          left join public.pos_planilla pl on pl.producto_id = o.producto_id and pl.grupo = p_grupo
          where o.combo_id = p_combo and o.grupo = p_grupo and o.reemplaza_id = p_producto)
    else (select greatest(coalesce(public.pos_planilla_stock(pl), 0), 0)
          from (select 1) x
          left join public.pos_planilla pl on pl.producto_id = p_producto and pl.grupo = p_grupo)
  end
$$;
revoke all on function public.pos_combo_linea_stock(uuid, text, uuid) from public, anon, authenticated;

-- Descontar al vender: las líneas con opciones se llenan en orden
create or replace function public.pos_planilla_descontar()
returns trigger language plpgsql security definer set search_path to '' as $$
declare
  v_venta uuid;
  v_grupo text;
  v_stock integer;
  v_plan jsonb;
  v_falta integer;
  v_toma integer;
  r record;
  s record;
  o record;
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

    -- a) productos sueltos y líneas de receta sin opciones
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

    -- b) líneas con opciones: primero la de menor orden que tenga stock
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

      v_falta := s.cant;
      for o in
        select op.producto_id, public.pos_planilla_stock(pl) as stock
        from public.pos_combo_opcion op
        join public.pos_planilla pl on pl.producto_id = op.producto_id and pl.grupo = v_grupo
        where op.combo_id = s.combo_id and op.grupo = v_grupo and op.reemplaza_id = s.reemplaza_id
        order by op.orden
      loop
        exit when v_falta <= 0;
        v_toma := least(v_falta, greatest(o.stock - coalesce((v_plan->>o.producto_id::text)::integer, 0), 0));
        if v_toma > 0 then
          v_plan := v_plan || jsonb_build_object(o.producto_id::text,
                      coalesce((v_plan->>o.producto_id::text)::integer, 0) + v_toma);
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

    -- c) descontar (orden fijo para evitar bloqueos cruzados)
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

-- Ver la planilla: el stock del combo cuenta todas las opciones del mezclador
create or replace function public.pos_planilla_ver(p_grupo text default null)
returns jsonb language plpgsql stable security definer set search_path to '' as $$
declare
  v_caja public.pos_cajas;
  v_admin boolean;
  v_grupo text;
  v_productos jsonb;
  v_combos jsonb;
  v_catalogo jsonb;
  v_descuento bigint;
  v_activa boolean;
begin
  if auth.uid() is null then raise exception 'Debes iniciar sesión.'; end if;
  v_admin := exists (select 1 from public.pos_administradores a where a.usuario_id = auth.uid());
  v_caja := public.pos_planilla_caja_actual();

  if p_grupo is not null and v_admin then
    if p_grupo not in (select grupo_stock from public.pos_cajas) then
      raise exception 'Ese grupo de cajas no existe.';
    end if;
    v_grupo := p_grupo;
  else
    v_grupo := v_caja.grupo_stock;
  end if;

  if v_grupo is null then raise exception 'No tienes una caja activa asignada.'; end if;

  v_activa := public.pos_planilla_activa(v_grupo);

  select coalesce(jsonb_agg(jsonb_build_object(
      'id', pr.id, 'nombre', pr.nombre, 'categoria', pr.categoria,
      'e', jsonb_build_array(pl.e1, pl.e2, pl.e3, pl.e4, pl.e5),
      'dev', pl.devolucion,
      'uti', coalesce(pl.vendido, 0),
      'stock', case when pl.producto_id is null then 0 else public.pos_planilla_stock(pl) end
    ) order by array_position(array['Botellas','Cervezas','Mezcladores','Cigarros']::text[], pr.categoria), pr.nombre), '[]'::jsonb)
  into v_productos
  from public.productos pr
  left join public.pos_planilla pl on pl.producto_id = pr.id and pl.grupo = v_grupo
  where pr.en_planilla;

  select coalesce(jsonb_agg(c order by c->>'nombre'), '[]'::jsonb) into v_combos
  from (
    select jsonb_build_object(
      'id', co.id, 'nombre', co.nombre,
      'receta', coalesce((
        select jsonb_agg(jsonb_build_object('producto_id', r.producto_id, 'nombre', i.nombre,
                                            'categoria', i.categoria, 'cantidad', r.cantidad,
                                            'opciones', (select jsonb_agg(op_pr.nombre order by op.orden)
                                                         from public.pos_combo_opcion op
                                                         join public.productos op_pr on op_pr.id = op.producto_id
                                                         where op.combo_id = co.id and op.grupo = v_grupo
                                                           and op.reemplaza_id = r.producto_id)) order by i.nombre)
        from public.pos_combo_receta r join public.productos i on i.id = r.producto_id
        where r.combo_id = co.id), '[]'::jsonb),
      'stock', (
        select min(floor(public.pos_combo_linea_stock(co.id, v_grupo, r.producto_id)::numeric / r.cantidad))::integer
        from public.pos_combo_receta r
        where r.combo_id = co.id)
    ) as c
    from public.productos co
    where co.categoria = 'Combos'
       or exists (select 1 from public.pos_combo_receta r where r.combo_id = co.id)
  ) x;

  -- Ventas del turno abierto de las cajas de esta barra (sin anuladas)
  with vendidos as (
    select vp.producto_id, sum(vp.cantidad)::bigint as cant, sum(vp.subtotal_bs)::bigint as subtotal
    from public.pos_venta_productos vp
    join public.pos_ventas v on v.id = vp.venta_id
    join public.pos_turnos t on t.id = v.turno_id
    join public.pos_cajas c on c.id = t.caja_id
    where c.grupo_stock = v_grupo and t.estado = 'abierto'
      and lower(coalesce(v.estado, '')) not in ('anulada','anulado','cancelada','cancelado')
    group by vp.producto_id
  )
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', pr.id, 'nombre', pr.nombre, 'categoria', pr.categoria, 'precio', pr.precio,
      'cant', coalesce(vd.cant, 0), 'subtotal', coalesce(vd.subtotal, 0)
    ) order by pr.categoria, pr.nombre), '[]'::jsonb)
  into v_catalogo
  from public.productos pr
  left join vendidos vd on vd.producto_id = pr.id
  where pr.solo_inventario is not true or vd.cant is not null;

  select coalesce(sum(v.descuento_bs), 0) into v_descuento
  from public.pos_ventas v
  join public.pos_turnos t on t.id = v.turno_id
  join public.pos_cajas c on c.id = t.caja_id
  where c.grupo_stock = v_grupo and t.estado = 'abierto'
    and lower(coalesce(v.estado, '')) not in ('anulada','anulado','cancelada','cancelado');

  return jsonb_build_object(
    'grupo', v_grupo,
    'caja_numero', v_caja.numero,
    'caja_nombre', v_caja.nombre,
    'es_admin', v_admin,
    'puede_editar', v_caja.numero is not null and v_caja.numero <> 2 and v_caja.grupo_stock = v_grupo,
    'activa', v_activa,
    'actualizado', (select max(actualizado_en) from public.pos_planilla where grupo = v_grupo),
    'grupos', (select jsonb_agg(distinct grupo_stock) from public.pos_cajas where activa),
    'cajas_grupo', (select jsonb_agg(jsonb_build_object('numero', numero, 'nombre', nombre) order by numero)
                    from public.pos_cajas where grupo_stock = v_grupo and activa),
    'productos', v_productos,
    'combos', v_combos,
    'catalogo', v_catalogo,
    'descuento_bs', v_descuento
  );
end $$;

-- Todas las cajas: COMBO VODKA = VODKA 1825 + (SIMBA POMELO mientras haya, luego SPRITE 990ML)
-- (pedido de cristian 2026-12-26; reemplaza la versión solo-Cholet con SPRITE 2L)
delete from public.pos_combo_opcion
where combo_id = (select id from public.productos where nombre = 'COMBO VODKA');

insert into public.pos_combo_opcion (combo_id, grupo, reemplaza_id, producto_id, orden)
select co.id, g.grupo_stock, re.id, op.id, x.orden
from (values ('SIMBA POMELO', 1), ('SPRITE 990ML', 2)) as x(nombre, orden)
join public.productos op on op.nombre = x.nombre
cross join (select distinct grupo_stock from public.pos_cajas) g
cross join public.productos co
cross join public.productos re
where co.nombre = 'COMBO VODKA' and re.nombre = 'SPRITE 990ML'
on conflict (combo_id, grupo, reemplaza_id, producto_id) do update set orden = excluded.orden;
