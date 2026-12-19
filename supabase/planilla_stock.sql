-- PayPos Pacha Sunset · Planilla de entregas y stock por grupo de cajas
--   principal = Caja 1 + Caja 2 (una sola tabla; solo Caja 1 escribe)
--   caja3     = Caja 3 (Cholet)
--   caja4     = Caja 4 (VIP)
-- Al vender se descuenta (UTI.) y, si la planilla del grupo ya tiene entregas,
-- no deja vender más de lo que hay. Las ventas simultáneas se ordenan con
-- bloqueo de fila, así nunca se vende de más.
-- Al cerrar la última caja abierta del grupo, se guarda una copia y se borra.

-- 1. Qué productos van en la planilla y a qué grupo pertenece cada caja
alter table public.productos
  add column if not exists en_planilla boolean not null default false;

update public.productos
set en_planilla = true
where categoria in ('Botellas', 'Cervezas', 'Mezcladores', 'Cigarros')
  and en_planilla = false;

alter table public.pos_cajas
  add column if not exists grupo_stock text;

update public.pos_cajas set grupo_stock = case
  when numero in (1, 2) then 'principal'
  else 'caja' || numero::text end
where grupo_stock is null;

alter table public.pos_cajas alter column grupo_stock set not null;

-- 2. Receta de cada combo (botella + mezclador)
create table if not exists public.pos_combo_receta (
  combo_id uuid not null references public.productos(id) on delete cascade,
  producto_id uuid not null references public.productos(id) on delete restrict,
  cantidad integer not null check (cantidad between 1 and 20),
  primary key (combo_id, producto_id),
  check (combo_id <> producto_id)
);
alter table public.pos_combo_receta enable row level security;

-- 3. La planilla
create table if not exists public.pos_planilla (
  grupo text not null,
  producto_id uuid not null references public.productos(id) on delete cascade,
  e1 integer, e2 integer, e3 integer, e4 integer, e5 integer,
  devolucion integer,
  vendido integer not null default 0,
  actualizado_en timestamptz not null default clock_timestamp(),
  actualizado_por uuid,
  primary key (grupo, producto_id),
  check (coalesce(e1,0) between -9999 and 9999 and coalesce(e2,0) between -9999 and 9999
     and coalesce(e3,0) between -9999 and 9999 and coalesce(e4,0) between -9999 and 9999
     and coalesce(e5,0) between -9999 and 9999 and coalesce(devolucion,0) between 0 and 9999)
);
alter table public.pos_planilla enable row level security;

-- Lo que descontó cada venta (para devolverlo si se anula)
create table if not exists public.pos_planilla_movimientos (
  venta_id uuid not null references public.pos_ventas(id) on delete cascade,
  grupo text not null,
  producto_id uuid not null,
  cantidad integer not null,
  primary key (venta_id, producto_id)
);
alter table public.pos_planilla_movimientos enable row level security;

-- Copia de cada planilla al cerrar
create table if not exists public.pos_planilla_historial (
  id uuid primary key default gen_random_uuid(),
  grupo text not null,
  cerrado_en timestamptz not null default clock_timestamp(),
  datos jsonb not null
);
alter table public.pos_planilla_historial enable row level security;

-- 4. Funciones de apoyo
create or replace function public.pos_planilla_stock(p public.pos_planilla)
returns integer language sql immutable set search_path to '' as $$
  select coalesce(p.e1,0) + coalesce(p.e2,0) + coalesce(p.e3,0) + coalesce(p.e4,0)
       + coalesce(p.e5,0) - coalesce(p.devolucion,0) - p.vendido
$$;

-- La planilla está "activa" cuando ya se cargó al menos una entrega.
create or replace function public.pos_planilla_activa(p_grupo text)
returns boolean language sql stable security definer set search_path to '' as $$
  select exists (
    select 1 from public.pos_planilla p
    where p.grupo = p_grupo
      and coalesce(p.e1,0)+coalesce(p.e2,0)+coalesce(p.e3,0)+coalesce(p.e4,0)+coalesce(p.e5,0) > 0
  )
$$;

-- Caja del usuario que llama
create or replace function public.pos_planilla_caja_actual()
returns public.pos_cajas language sql stable security definer set search_path to '' as $$
  select c.* from public.pos_cajeros u
  join public.pos_cajas c on c.id = u.caja_id
  where u.usuario_id = auth.uid() and u.activo = true and c.activa = true
  limit 1
$$;

-- 5. Ver la planilla (Caja 1/2 ven "principal"; Caja 3 y 4 la suya).
--    Un administrador puede pedir otro grupo con p_grupo.
create or replace function public.pos_planilla_ver(p_grupo text default null)
returns jsonb language plpgsql stable security definer set search_path to '' as $$
declare
  v_caja public.pos_cajas;
  v_admin boolean;
  v_grupo text;
  v_productos jsonb;
  v_combos jsonb;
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
        select jsonb_agg(jsonb_build_object('producto_id', r.producto_id, 'nombre', i.nombre, 'cantidad', r.cantidad) order by i.nombre)
        from public.pos_combo_receta r join public.productos i on i.id = r.producto_id
        where r.combo_id = co.id), '[]'::jsonb),
      'stock', (
        select min(floor(greatest(coalesce(public.pos_planilla_stock(pl), 0), 0)::numeric / r.cantidad))::integer
        from public.pos_combo_receta r
        left join public.pos_planilla pl on pl.producto_id = r.producto_id and pl.grupo = v_grupo
        where r.combo_id = co.id)
    ) as c
    from public.productos co
    where co.categoria = 'Combos'
       or exists (select 1 from public.pos_combo_receta r where r.combo_id = co.id)
  ) x;

  return jsonb_build_object(
    'grupo', v_grupo,
    'caja_numero', v_caja.numero,
    'es_admin', v_admin,
    'puede_editar', v_caja.numero is not null and v_caja.numero <> 2 and v_caja.grupo_stock = v_grupo,
    'activa', v_activa,
    'actualizado', (select max(actualizado_en) from public.pos_planilla where grupo = v_grupo),
    'grupos', (select jsonb_agg(distinct grupo_stock) from public.pos_cajas where activa),
    'productos', v_productos,
    'combos', v_combos
  );
end $$;

-- 6. Guardar una casilla (e1..e5 o dev). Solo Caja 1 (principal), Caja 3 y Caja 4.
create or replace function public.pos_planilla_guardar(p_producto_id uuid, p_campo text, p_valor integer)
returns jsonb language plpgsql security definer set search_path to '' as $$
declare
  v_caja public.pos_cajas;
  v_fila public.pos_planilla;
begin
  if auth.uid() is null then raise exception 'Debes iniciar sesión.'; end if;
  v_caja := public.pos_planilla_caja_actual();
  if v_caja.id is null then raise exception 'No tienes una caja activa asignada.'; end if;
  if v_caja.numero = 2 then raise exception 'Las entregas de barra principal se cargan en Caja 1.'; end if;
  if p_campo not in ('e1','e2','e3','e4','e5','dev') then raise exception 'Casilla no válida.'; end if;
  if p_valor is not null and p_campo = 'dev' and p_valor not between 0 and 9999 then raise exception 'La devolución debe estar entre 0 y 9999.'; end if;
  if p_valor is not null and p_valor not between -9999 and 9999 then raise exception 'La cantidad debe estar entre -9999 y 9999.'; end if;
  if not exists (select 1 from public.productos where id = p_producto_id and en_planilla) then
    raise exception 'Ese producto no está en la planilla.';
  end if;

  insert into public.pos_planilla (grupo, producto_id) values (v_caja.grupo_stock, p_producto_id)
  on conflict do nothing;

  update public.pos_planilla set
    e1 = case when p_campo = 'e1' then p_valor else e1 end,
    e2 = case when p_campo = 'e2' then p_valor else e2 end,
    e3 = case when p_campo = 'e3' then p_valor else e3 end,
    e4 = case when p_campo = 'e4' then p_valor else e4 end,
    e5 = case when p_campo = 'e5' then p_valor else e5 end,
    devolucion = case when p_campo = 'dev' then p_valor else devolucion end,
    actualizado_en = clock_timestamp(),
    actualizado_por = auth.uid()
  where grupo = v_caja.grupo_stock and producto_id = p_producto_id
  returning * into v_fila;

  return jsonb_build_object('producto_id', p_producto_id, 'stock', public.pos_planilla_stock(v_fila),
                            'uti', v_fila.vendido);
end $$;

-- 7. Receta de un combo (solo administradores)
create or replace function public.pos_combo_receta_guardar(p_combo_id uuid, p_items jsonb)
returns jsonb language plpgsql security definer set search_path to '' as $$
begin
  if not exists (select 1 from public.pos_administradores a where a.usuario_id = auth.uid()) then
    raise exception 'Solo un administrador puede cambiar las recetas.';
  end if;
  if jsonb_typeof(p_items) is distinct from 'array' then raise exception 'Receta no válida.'; end if;
  delete from public.pos_combo_receta where combo_id = p_combo_id;
  insert into public.pos_combo_receta (combo_id, producto_id, cantidad)
  select p_combo_id, (i->>'producto_id')::uuid, sum((i->>'cantidad')::integer)
  from jsonb_array_elements(p_items) i
  where (i->>'producto_id') is not null and coalesce((i->>'cantidad')::integer, 0) > 0
  group by 2;
  return jsonb_build_object('combo_id', p_combo_id, 'items', jsonb_array_length(p_items));
end $$;

-- 8. Descontar al vender (una vez por pedido, bloqueando en orden fijo)
create or replace function public.pos_planilla_descontar()
returns trigger language plpgsql security definer set search_path to '' as $$
declare
  v_venta uuid;
  v_grupo text;
  v_stock integer;
  r record;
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

    for r in
      with lineas as (
        select producto_id, sum(cantidad)::integer as cant from nuevas where venta_id = v_venta group by 1
      ), req as (
        select l.producto_id, l.cant from lineas l
        join public.productos p on p.id = l.producto_id where p.en_planilla
        union all
        select rc.producto_id, l.cant * rc.cantidad from lineas l
        join public.pos_combo_receta rc on rc.combo_id = l.producto_id
      )
      select req.producto_id, sum(req.cant)::integer as cant, pr.nombre
      from req join public.productos pr on pr.id = req.producto_id
      group by req.producto_id, pr.nombre
      order by req.producto_id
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

drop trigger if exists pos_planilla_descontar on public.pos_venta_productos;
create trigger pos_planilla_descontar
after insert on public.pos_venta_productos
referencing new table as nuevas
for each statement execute function public.pos_planilla_descontar();

-- 9. Devolver al anular una venta
create or replace function public.pos_planilla_devolver_anulada()
returns trigger language plpgsql security definer set search_path to '' as $$
declare r record;
begin
  for r in
    select * from public.pos_planilla_movimientos where venta_id = new.id order by producto_id
  loop
    update public.pos_planilla
    set vendido = greatest(vendido - r.cantidad, 0), actualizado_en = clock_timestamp()
    where grupo = r.grupo and producto_id = r.producto_id;
  end loop;
  delete from public.pos_planilla_movimientos where venta_id = new.id;
  return null;
end $$;

drop trigger if exists pos_planilla_devolver_anulada on public.pos_ventas;
create trigger pos_planilla_devolver_anulada
after update of estado on public.pos_ventas
for each row
when (lower(coalesce(new.estado, '')) in ('anulada','anulado','cancelada','cancelado')
      and lower(coalesce(old.estado, '')) not in ('anulada','anulado','cancelada','cancelado'))
execute function public.pos_planilla_devolver_anulada();

-- 10. Al cerrar la última caja abierta del grupo: copia y borra
create or replace function public.pos_planilla_cerrar_grupo()
returns trigger language plpgsql security definer set search_path to '' as $$
declare v_grupo text;
begin
  select grupo_stock into v_grupo from public.pos_cajas where id = new.caja_id;
  if v_grupo is null then return null; end if;

  -- ¿Queda alguna caja del grupo con turno abierto?
  if exists (
    select 1 from public.pos_turnos t join public.pos_cajas c on c.id = t.caja_id
    where c.grupo_stock = v_grupo and t.estado = 'abierto'
  ) then
    return null;
  end if;

  perform pg_advisory_xact_lock(hashtextextended('planilla:' || v_grupo, 0));

  if exists (select 1 from public.pos_planilla where grupo = v_grupo) then
    insert into public.pos_planilla_historial (grupo, datos)
    select v_grupo, jsonb_agg(jsonb_build_object(
      'producto', pr.nombre, 'e', jsonb_build_array(pl.e1, pl.e2, pl.e3, pl.e4, pl.e5),
      'dev', pl.devolucion, 'uti', pl.vendido, 'stock', public.pos_planilla_stock(pl)) order by pr.nombre)
    from public.pos_planilla pl join public.productos pr on pr.id = pl.producto_id
    where pl.grupo = v_grupo;

    delete from public.pos_planilla where grupo = v_grupo;
    delete from public.pos_planilla_movimientos where grupo = v_grupo;
  end if;
  return null;
end $$;

drop trigger if exists pos_planilla_cerrar_grupo on public.pos_turnos;
create constraint trigger pos_planilla_cerrar_grupo
after update of estado on public.pos_turnos
deferrable initially deferred
for each row
when (new.estado = 'cerrado' and old.estado is distinct from 'cerrado')
execute function public.pos_planilla_cerrar_grupo();

-- 11. Permisos
revoke all on function public.pos_planilla_ver(text) from public, anon;
revoke all on function public.pos_planilla_guardar(uuid, text, integer) from public, anon;
revoke all on function public.pos_combo_receta_guardar(uuid, jsonb) from public, anon;
revoke all on function public.pos_planilla_activa(text) from public, anon;
revoke all on function public.pos_planilla_caja_actual() from public, anon, authenticated;
grant execute on function public.pos_planilla_ver(text) to authenticated;
grant execute on function public.pos_planilla_guardar(uuid, text, integer) to authenticated;
grant execute on function public.pos_combo_receta_guardar(uuid, jsonb) to authenticated;

-- 12. Recetas iniciales (de la página de cuadre de caja)
insert into public.pos_combo_receta (combo_id, producto_id, cantidad)
select co.id, pr.id, x.cant
from (values
  ('COMBO FERNET BRANCA', 'FERNET BRANCA', 1), ('COMBO FERNET BRANCA', 'COCA COLA 2L', 1),
  ('COMBO HAVANA RESERVA 1L', 'HAVANA RESERVA', 1), ('COMBO HAVANA RESERVA 1L', 'COCA COLA 2L', 1),
  ('COMBO HAVANA ESPECIAL', 'HAVANA ESPECIAL', 1), ('COMBO HAVANA ESPECIAL', 'COCA COLA 2L', 1),
  ('COMBO HAVANA 7 AÑOS', 'HAVANA 7 AÑOS', 1), ('COMBO HAVANA 7 AÑOS', 'COCA COLA 2L', 1),
  ('COMBO VODKA', 'VODKA 1825', 1), ('COMBO VODKA', 'SIMBA POMELO', 1),
  ('COMBO GIN FRUTILLA', 'GIN FRUTILLA', 1), ('COMBO GIN FRUTILLA', 'AGUA TÓNICA', 2),
  ('COMBO GIN FRUTOS DEL BOSQUE', 'GIN FRUTOS DEL BOSQUE', 1), ('COMBO GIN FRUTOS DEL BOSQUE', 'AGUA TÓNICA', 2),
  ('COMBO GIN LA REPÚBLICA AMAZÓNICO', 'GIN AMAZÓNICO', 1), ('COMBO GIN LA REPÚBLICA AMAZÓNICO', 'AGUA TÓNICA', 2),
  ('COMBO GIN LA REPÚBLICA ANDINO', 'GIN ANDINO', 1), ('COMBO GIN LA REPÚBLICA ANDINO', 'AGUA TÓNICA', 2),
  ('COMBO GIN MANZANA', 'GIN MANZANA', 1), ('COMBO GIN MANZANA', 'AGUA TÓNICA', 2),
  ('COMBO FLAMBOYANT DELFÍN ROSADO', 'GIN FLAMBOYANT ROSADO', 1), ('COMBO FLAMBOYANT DELFÍN ROSADO', 'AGUA TÓNICA', 2),
  ('COMBO JAGER', 'JAGERMEISTER', 1), ('COMBO JAGER', 'RED BULL', 2),
  ('COMBO CASA REAL', 'CASA REAL', 1),
  ('COMBO DON LUCHO', 'DON LUCHO', 1),
  ('COMBO CRISTALINO', 'CRISTALINO', 1),
  ('COMBO APEROL SPRITZ', 'APEROL', 1),
  ('COMBO CHIVAS REGAL 12 AÑOS', 'CHIVAS REGAL 12 AÑOS', 1),
  ('COMBO JOHNNIE WALKER BLACK LABEL', 'JOHNNIE WALKER BLACK LABEL', 1)
) as x(combo, producto, cant)
join public.productos co on upper(co.nombre) = upper(x.combo)
join public.productos pr on upper(pr.nombre) = upper(x.producto)
on conflict (combo_id, producto_id) do nothing;
