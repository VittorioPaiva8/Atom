-- Rodar no pgAdmin, no banco "postgres", com um usuário superusuário (uma vez).
-- Deixa o atom_leitura ver o espaço em disco da partição onde ficam os dados do Postgres.
CREATE OR REPLACE FUNCTION public.atom_disco()
RETURNS TABLE (disco_total bigint, disco_usado bigint, disco_livre bigint, ponto text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  pasta text := current_setting('data_directory');
  linha text;
BEGIN
  CREATE TEMP TABLE IF NOT EXISTS atom_df (l text) ON COMMIT DROP;
  TRUNCATE atom_df;
  EXECUTE format('COPY atom_df FROM PROGRAM %L', 'df -PB1 ' || quote_literal(pasta) || ' | tail -1');
  SELECT l INTO linha FROM atom_df LIMIT 1;
  -- Filesystem 1-blocks Used Available Capacity Mounted
  disco_total := split_part(regexp_replace(linha, '\s+', ' ', 'g'), ' ', 2)::bigint;
  disco_usado := split_part(regexp_replace(linha, '\s+', ' ', 'g'), ' ', 3)::bigint;
  disco_livre := split_part(regexp_replace(linha, '\s+', ' ', 'g'), ' ', 4)::bigint;
  ponto       := split_part(regexp_replace(linha, '\s+', ' ', 'g'), ' ', 6);
  RETURN NEXT;
END $$;
REVOKE ALL ON FUNCTION public.atom_disco() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.atom_disco() TO atom_leitura;
