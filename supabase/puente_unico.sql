-- PayPos Pacha Sunset · Puente de impresión único
-- Todas las cajas mandan sus comandas a la cola pos_impresion_trabajos.
--   Caja 1 y Caja 2 -> destino "principal" (impresora USB de la laptop de Caja 1)
--   Caja 3 (Cholet) -> destino "caja3"     (impresora USB de su laptop)
--   Caja 4 (VIP)    -> destino "caja4"     (impresora USB de su laptop)
-- Cada caja tiene un "modo":
--   usb_local: como antes (la página manda la comanda al programa local 127.0.0.1:17891)
--   puente:    la comanda va a la cola y la imprime el puente de su laptop
-- Una caja pasa sola a "puente" la primera vez que el puente de su destino
-- se conecta con la impresora encontrada (pos_impresion_ping).

-- 1. Modo por caja
alter table public.pos_impresion_rutas
  add column if not exists modo text not null default 'usb_local';

do $$ begin
  alter table public.pos_impresion_rutas
    add constraint pos_impresion_rutas_modo_check
    check (modo in ('usb_local', 'puente'));
exception when duplicate_object then null; end $$;

-- Caja 2 ya trabajaba con la cola.
update public.pos_impresion_rutas as r
set modo = 'puente'
from public.pos_cajas as c
where c.id = r.caja_id and c.numero = 2 and r.modo <> 'puente';

-- 2. Estado de cada puente (y varios equipos por destino durante el cambio)
alter table public.pos_impresion_puentes
  drop constraint if exists pos_impresion_puentes_destino_key;

alter table public.pos_impresion_puentes
  add column if not exists equipo text,
  add column if not exists impresora text,
  add column if not exists impresora_ok boolean,
  add column if not exists ultimo_contacto timestamptz,
  add column if not exists ultimo_error text;

create index if not exists pos_impresion_trabajos_cola_idx
  on public.pos_impresion_trabajos (destino, estado, creado_en);

-- 3. Encolar la comanda de toda caja que use el puente
create or replace function public.pos_encolar_comanda_principal()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_caja public.pos_cajas%rowtype;
  v_productos jsonb;
  v_pagos jsonb;
begin
  select caja.* into v_caja
  from public.pos_turnos as turno
  join public.pos_cajas as caja on caja.id = turno.caja_id
  where turno.id = new.turno_id;

  if not found then
    raise exception 'No se pudo identificar la caja de la venta.';
  end if;

  -- Solo las cajas que ya trabajan con el puente.
  if not exists (
    select 1 from public.pos_impresion_rutas as ruta
    where ruta.caja_id = v_caja.id and ruta.modo = 'puente'
  ) then
    return new;
  end if;

  if exists (
    select 1 from public.pos_impresion_trabajos where venta_id = new.id
  ) then
    return new;
  end if;

  select jsonb_agg(
    jsonb_build_object(
      'producto_id', p.producto_id,
      'nombre', p.nombre,
      'categoria', p.categoria,
      'cantidad', p.cantidad,
      'precio_unitario_bs', p.precio_unitario_bs
    ) order by p.producto_id
  ) into v_productos
  from public.pos_venta_productos as p
  where p.venta_id = new.id;

  if v_productos is null then
    raise exception 'No se puede preparar una comanda sin productos.';
  end if;

  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'metodo', p.metodo,
        'monto_bs', p.monto_bs,
        'recibido_bs', p.recibido_bs
      ) order by p.metodo
    ),
    '[]'::jsonb
  ) into v_pagos
  from public.pos_venta_pagos as p
  where p.venta_id = new.id;

  insert into public.pos_impresion_trabajos (venta_id, caja_id, contenido)
  values (
    new.id,
    v_caja.id,
    jsonb_build_object(
      'version', 1,
      'venta_id', new.id,
      'numero', new.numero,
      'creada_en', new.creada_en,
      'caja_numero', v_caja.numero,
      'caja_nombre', v_caja.nombre,
      'nota', new.nota,
      'productos', v_productos,
      'pagos', v_pagos
    )
  )
  on conflict (venta_id) do nothing;

  return new;
end;
$function$;

-- 4. Reservar: cualquier caja de su destino (antes solo Caja 2).
--    No imprime comandas de hace más de 6 horas.
create or replace function public.pos_impresion_reservar()
returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_usuario uuid := auth.uid();
  v_destino text;
  v_trabajo public.pos_impresion_trabajos%rowtype;
begin
  if v_usuario is null then
    raise exception 'Debes iniciar sesión.';
  end if;

  select puente.destino into v_destino
  from public.pos_impresion_puentes as puente
  where puente.usuario_id = v_usuario and puente.activo = true
  for share;

  if not found then
    raise exception 'Esta cuenta no es un puente autorizado.';
  end if;

  select trabajo.* into v_trabajo
  from public.pos_impresion_trabajos as trabajo
  where trabajo.destino = v_destino
    and trabajo.creado_en > clock_timestamp() - interval '6 hours'
    and (
      trabajo.estado = 'pendiente'
      or (trabajo.estado = 'reservado'
          and trabajo.reserva_hasta < clock_timestamp())
    )
  order by trabajo.creado_en, trabajo.id
  limit 1
  for update skip locked;

  if not found then
    return null;
  end if;

  update public.pos_impresion_trabajos
  set estado = 'reservado',
      reservado_por = v_usuario,
      reserva_token = gen_random_uuid(),
      reserva_hasta = clock_timestamp() + interval '60 seconds',
      intentos = intentos + 1
  where id = v_trabajo.id
  returning * into v_trabajo;

  return jsonb_build_object(
    'id', v_trabajo.id,
    'venta_id', v_trabajo.venta_id,
    'copia_de', v_trabajo.copia_de,
    'reserva_token', v_trabajo.reserva_token,
    'reserva_hasta', v_trabajo.reserva_hasta,
    'intentos', v_trabajo.intentos,
    'creado_en', v_trabajo.creado_en,
    'contenido', v_trabajo.contenido
  );
end;
$function$;

-- 5. Devolver a la cola un trabajo que no se pudo imprimir
--    (impresora apagada, sin papel, desconectada...). Se reintenta solo.
create or replace function public.pos_impresion_devolver(
  p_trabajo_id uuid,
  p_reserva_token uuid,
  p_error text
)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_usuario uuid := auth.uid();
  v_destino text;
  v_trabajo public.pos_impresion_trabajos%rowtype;
begin
  if v_usuario is null then
    raise exception 'Debes iniciar sesión.';
  end if;

  select puente.destino into v_destino
  from public.pos_impresion_puentes as puente
  where puente.usuario_id = v_usuario and puente.activo = true;

  if not found then
    raise exception 'Esta cuenta no es un puente autorizado.';
  end if;

  select trabajo.* into v_trabajo
  from public.pos_impresion_trabajos as trabajo
  where trabajo.id = p_trabajo_id and trabajo.destino = v_destino
  for update;

  if not found then
    raise exception 'El trabajo no está disponible.';
  end if;

  if v_trabajo.reservado_por is distinct from v_usuario
     or v_trabajo.reserva_token is distinct from p_reserva_token then
    raise exception 'La reserva no pertenece a esta solicitud.';
  end if;

  if v_trabajo.estado not in ('reservado', 'enviando') then
    return jsonb_build_object('id', v_trabajo.id, 'estado', v_trabajo.estado);
  end if;

  update public.pos_impresion_trabajos
  set estado = 'pendiente',
      reservado_por = null,
      reserva_token = null,
      reserva_hasta = null,
      envio_iniciado_en = null,
      ultimo_error = left(coalesce(nullif(btrim(p_error), ''), 'Error de impresión'), 1000)
  where id = v_trabajo.id;

  return jsonb_build_object('id', v_trabajo.id, 'estado', 'pendiente');
end;
$function$;

-- 6. Señal de vida del puente. Si encontró su impresora, sus cajas
--    pasan a modo "puente".
create or replace function public.pos_impresion_ping(
  p_equipo text,
  p_impresora text,
  p_impresora_ok boolean,
  p_error text default null
)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_usuario uuid := auth.uid();
  v_puente public.pos_impresion_puentes%rowtype;
  v_cajas jsonb;
begin
  if v_usuario is null then
    raise exception 'Debes iniciar sesión.';
  end if;

  update public.pos_impresion_puentes
  set equipo = left(nullif(btrim(p_equipo), ''), 120),
      impresora = left(nullif(btrim(p_impresora), ''), 200),
      impresora_ok = coalesce(p_impresora_ok, false),
      ultimo_contacto = clock_timestamp(),
      ultimo_error = left(nullif(btrim(p_error), ''), 1000)
  where usuario_id = v_usuario and activo = true
  returning * into v_puente;

  if not found then
    raise exception 'Esta cuenta no es un puente autorizado.';
  end if;

  if coalesce(p_impresora_ok, false) then
    update public.pos_impresion_rutas
    set modo = 'puente'
    where destino = v_puente.destino and modo <> 'puente';
  end if;

  select coalesce(jsonb_agg(
    jsonb_build_object('numero', c.numero, 'nombre', c.nombre, 'modo', r.modo)
    order by c.numero), '[]'::jsonb)
  into v_cajas
  from public.pos_impresion_rutas as r
  join public.pos_cajas as c on c.id = r.caja_id
  where r.destino = v_puente.destino;

  return jsonb_build_object(
    'nombre', v_puente.nombre,
    'destino', v_puente.destino,
    'cajas', v_cajas,
    'pendientes', (
      select count(*) from public.pos_impresion_trabajos t
      where t.destino = v_puente.destino
        and t.estado in ('pendiente', 'reservado')
        and t.creado_en > clock_timestamp() - interval '6 hours'
    )
  );
end;
$function$;

-- 7. Para la página: cómo imprime mi caja y si su puente está conectado
create or replace function public.pos_mi_impresion()
returns jsonb
language plpgsql
stable
security definer
set search_path to ''
as $function$
declare
  v_usuario uuid := auth.uid();
  v_caja public.pos_cajas%rowtype;
  v_ruta public.pos_impresion_rutas%rowtype;
  v_ultimo timestamptz;
  v_ok boolean;
begin
  if v_usuario is null then
    raise exception 'Debes iniciar sesión.';
  end if;

  select c.* into v_caja
  from public.pos_cajeros as u
  join public.pos_cajas as c on c.id = u.caja_id
  where u.usuario_id = v_usuario and u.activo = true and c.activa = true
  limit 1;

  if not found then
    return null;
  end if;

  select r.* into v_ruta
  from public.pos_impresion_rutas as r
  where r.caja_id = v_caja.id;

  -- Puente más reciente de ese destino que ya informa su estado.
  select p.ultimo_contacto, p.impresora_ok
  into v_ultimo, v_ok
  from public.pos_impresion_puentes as p
  where p.destino = v_ruta.destino and p.activo = true
    and p.ultimo_contacto is not null
  order by p.ultimo_contacto desc
  limit 1;

  return jsonb_build_object(
    'caja_numero', v_caja.numero,
    'modo', coalesce(v_ruta.modo, 'usb_local'),
    'destino', v_ruta.destino,
    -- null = todavía ningún puente nuevo informó; true/false = estado real
    'puente_conectado', case
      when v_ultimo is null then null
      else (v_ultimo > clock_timestamp() - interval '90 seconds'
            and coalesce(v_ok, false))
    end,
    'pendientes', (
      select count(*) from public.pos_impresion_trabajos t
      where t.destino = v_ruta.destino
        and t.estado in ('pendiente', 'reservado')
        and t.creado_en > clock_timestamp() - interval '6 hours'
        and t.creado_en < clock_timestamp() - interval '20 seconds'
    )
  );
end;
$function$;

-- 8. Reimprimir: las cajas en modo puente mandan la copia a la cola.
create or replace function public.pos_reimprimir_comanda(p_venta_id uuid, p_solicitud_id uuid)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_usuario uuid := auth.uid();
  v_caja_actual public.pos_cajas%rowtype;
  v_venta public.pos_ventas%rowtype;
  v_caja_original integer;
  v_datos jsonb;
  v_trabajo uuid;
  v_modo text;
begin
  if v_usuario is null then
    raise exception 'Debes iniciar sesión.';
  end if;

  if p_venta_id is null or p_solicitud_id is null then
    raise exception 'Falta identificar la orden o la solicitud.';
  end if;

  select c.* into v_caja_actual
  from public.pos_cajeros as u
  join public.pos_cajas as c on c.id = u.caja_id
  where u.usuario_id = v_usuario and u.activo = true and c.activa = true
    and c.numero in (1, 2, 3, 4)
  limit 1;

  if not found then
    raise exception 'No tienes una caja activa asignada.';
  end if;

  -- C1 y C2 pueden consultar las cuatro cajas.
  -- C3 y C4 solo pueden solicitar sus propias ventas.
  select v.* into v_venta
  from public.pos_ventas as v
  join public.pos_turnos as t on t.id = v.turno_id
  join public.pos_cajas as c on c.id = t.caja_id
  where v.id = p_venta_id
    and c.numero in (1, 2, 3, 4)
    and (v_caja_actual.numero in (1, 2) or t.caja_id = v_caja_actual.id)
  for share of v;

  if not found then
    raise exception 'Esta orden no está disponible para tu caja.';
  end if;

  if lower(v_venta.estado::text) = 'anulada' then
    raise exception 'La orden está anulada.';
  end if;

  select c.numero into strict v_caja_original
  from public.pos_turnos as t
  join public.pos_cajas as c on c.id = t.caja_id
  where t.id = v_venta.turno_id;

  select jsonb_build_object(
    'version', 1,
    'venta_id', v_venta.id,
    'numero', v_venta.numero,
    'creada_en', v_venta.creada_en,
    'caja_numero', v_caja_actual.numero,
    'caja_nombre', v_caja_actual.nombre,
    'caja_original', v_caja_original,
    'nota', concat_ws(
      E'\n',
      'COPIA - REIMPRESION',
      format('ORDEN ORIGINAL: C%s / REIMPRESA EN: C%s',
             v_caja_original, v_caja_actual.numero),
      nullif(v_venta.nota, '')
    ),
    'productos', (
      select jsonb_agg(jsonb_build_object('nombre', p.nombre, 'cantidad', p.cantidad) order by p.id)
      from public.pos_venta_productos as p where p.venta_id = v_venta.id
    ),
    'pagos', (
      select jsonb_agg(jsonb_build_object('metodo', p.metodo, 'monto_bs', p.monto_bs) order by p.id)
      from public.pos_venta_pagos as p where p.venta_id = v_venta.id
    )
  ) into v_datos;

  if jsonb_typeof(v_datos->'productos') is distinct from 'array' then
    raise exception 'La orden no tiene productos para imprimir.';
  end if;

  select r.modo into v_modo
  from public.pos_impresion_rutas as r
  where r.caja_id = v_caja_actual.id;

  if v_caja_actual.numero in (1, 3, 4) and coalesce(v_modo, 'usb_local') = 'usb_local' then
    return jsonb_build_object('ruta', 'usb', 'solicitud_id', p_solicitud_id, 'datos', v_datos);
  end if;

  insert into public.pos_impresion_trabajos (id, venta_id, copia_de, caja_id, contenido)
  values (p_solicitud_id, null, v_venta.id, v_caja_actual.id, v_datos)
  on conflict (id) do nothing;

  select t.id into v_trabajo
  from public.pos_impresion_trabajos as t
  where t.id = p_solicitud_id and t.copia_de = v_venta.id and t.caja_id = v_caja_actual.id;

  if not found then
    raise exception 'Esa solicitud de copia pertenece a otra orden.';
  end if;

  return jsonb_build_object('ruta', 'puente', 'solicitud_id', v_trabajo);
end;
$function$;

-- 9. Permisos: solo usuarios con sesión
revoke all on function public.pos_impresion_devolver(uuid, uuid, text) from public, anon;
revoke all on function public.pos_impresion_ping(text, text, boolean, text) from public, anon;
revoke all on function public.pos_mi_impresion() from public, anon;
revoke all on function public.pos_impresion_reservar() from public, anon;
revoke all on function public.pos_reimprimir_comanda(uuid, uuid) from public, anon;
grant execute on function public.pos_impresion_devolver(uuid, uuid, text) to authenticated;
grant execute on function public.pos_impresion_ping(text, text, boolean, text) to authenticated;
grant execute on function public.pos_mi_impresion() to authenticated;
grant execute on function public.pos_impresion_reservar() to authenticated;
grant execute on function public.pos_reimprimir_comanda(uuid, uuid) to authenticated;
