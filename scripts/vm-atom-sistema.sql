-- Rodar no pgAdmin, no banco "postgres", como administrador (uma vez).
-- Deixa o usuário atom_leitura ver RAM, CPU e tempo ligado da VM, sem dar acesso a outros arquivos.
DROP FUNCTION IF EXISTS public.atom_sistema();
CREATE OR REPLACE FUNCTION public.atom_sistema()
RETURNS TABLE (mem_total bigint, mem_disponivel bigint, carga_1min numeric, cpus int, ligado_seg bigint)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  m text := pg_read_file('/proc/meminfo');
  l text := pg_read_file('/proc/loadavg');
  c text := pg_read_file('/proc/cpuinfo');
  u text := pg_read_file('/proc/uptime');
BEGIN
  mem_total      := (regexp_match(m, 'MemTotal:\s+(\d+)'))[1]::bigint * 1024;
  mem_disponivel := (regexp_match(m, 'MemAvailable:\s+(\d+)'))[1]::bigint * 1024;
  carga_1min     := split_part(l, ' ', 1)::numeric;
  cpus           := (SELECT count(*) FROM regexp_matches(c, '^processor', 'gm'));
  ligado_seg     := split_part(u, ' ', 1)::numeric::bigint;
  RETURN NEXT;
END $$;
REVOKE ALL ON FUNCTION public.atom_sistema() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.atom_sistema() TO atom_leitura;
