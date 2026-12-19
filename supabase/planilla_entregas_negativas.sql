-- Permite entregas negativas (ej. -2 para corregir) en la planilla. Devolución sigue 0..9999.
-- Correr una vez en Supabase (SQL Editor). La función pos_planilla_guardar está en planilla_stock.sql.
alter table public.pos_planilla drop constraint if exists pos_planilla_check;
alter table public.pos_planilla add constraint pos_planilla_check
  check (coalesce(e1,0) between -9999 and 9999 and coalesce(e2,0) between -9999 and 9999
     and coalesce(e3,0) between -9999 and 9999 and coalesce(e4,0) between -9999 and 9999
     and coalesce(e5,0) between -9999 and 9999 and coalesce(devolucion,0) between 0 and 9999);
