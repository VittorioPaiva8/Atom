-- Rodar no pgAdmin, no banco "postgres", com um usuário superusuário (uma vez).
-- Deixa o atom_leitura ler os contadores de CPU da VM (/proc/stat) para o modo "Ao vivo" mostrar CPU em %.
CREATE OR REPLACE FUNCTION public.atom_cpu()
RETURNS TABLE (total bigint, ocioso bigint)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  v bigint[] := (SELECT array_agg(x::bigint)
                   FROM unnest((regexp_split_to_array(split_part(pg_read_file('/proc/stat'), E'\n', 1), '\s+'))[2:9]) AS x);
BEGIN
  total  := v[1] + v[2] + v[3] + v[4] + v[5] + v[6] + v[7] + v[8];
  ocioso := v[4] + v[5]; -- idle + iowait
  RETURN NEXT;
END $$;
REVOKE ALL ON FUNCTION public.atom_cpu() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.atom_cpu() TO atom_leitura;
