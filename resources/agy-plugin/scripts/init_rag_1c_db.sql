-- ============================================================================
-- Скрипт инициализации локальной RAG-базы данных 1С:Предприятие 8
-- База данных: rag_1c_db
-- Схема: rag_1c
-- ============================================================================

-- 1. Подключение расширений (в схему public)
CREATE EXTENSION IF NOT EXISTS vector SCHEMA public;
CREATE EXTENSION IF NOT EXISTS pg_trgm SCHEMA public;
CREATE EXTENSION IF NOT EXISTS btree_gin SCHEMA public;

-- 2. Создание изолированной схемы
CREATE SCHEMA IF NOT EXISTS rag_1c;
SET search_path TO rag_1c, public;

-- 3. Создание доменов знаний
DO $$ BEGIN
    CREATE TYPE rag_1c.knowledge_domain AS ENUM (
        'platform_8_3_27',       -- Руководство разработчика 8.3.27
        'platform_admin_8_3_27', -- Руководство администратора 8.3.27
        'edt_2026_2',            -- Руководство 1С:EDT 2026.2 + CLI
        'v8std',                 -- Стандарты разработки 1С (#std...)
        'erp_2_5_lts',           -- 1С:ERP 2.5 LTS
        'ka_2_5_lts',            -- 1С:Комплексная автоматизация 2.5 LTS
        'bp_3_0_corp',           -- 1С:Бухгалтерия предприятия КОРП 3.0
        'dmc_3_0',               -- 1С:Документооборот КОРП 3.0
        'bsp',                   -- Устаревший алиас БСП (для обратной совместимости)
        'bsp3112doc',            -- Библиотека стандартных подсистем 3.1.12
        'bsp321doc',             -- Библиотека стандартных подсистем 3.2.1
        'sppr2doc',              -- Система проектирования прикладных решений (СППР 2)
        'vanessa_automation'     -- Документация Vanessa Automation 1.2.043.1
    );
EXCEPTION
    WHEN duplicate_object THEN null;
END $$;

-- Миграция ENUM для существующих БД
ALTER TYPE rag_1c.knowledge_domain ADD VALUE IF NOT EXISTS 'platform_admin_8_3_27';
ALTER TYPE rag_1c.knowledge_domain ADD VALUE IF NOT EXISTS 'bsp3112doc';
ALTER TYPE rag_1c.knowledge_domain ADD VALUE IF NOT EXISTS 'bsp321doc';
ALTER TYPE rag_1c.knowledge_domain ADD VALUE IF NOT EXISTS 'sppr2doc';

-- 4. Таблица источников знаний (книги, руководства, регламенты стандартов)
CREATE TABLE IF NOT EXISTS rag_1c.knowledge_sources (
    source_id       UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    domain          rag_1c.knowledge_domain NOT NULL,
    book_title      TEXT NOT NULL,
    file_name       TEXT NOT NULL,
    version_tag     TEXT NOT NULL,
    metadata        JSONB DEFAULT '{}'::jsonb,
    created_at      TIMESTAMPTZ DEFAULT now()
);

-- 5. Основная таблица фрагментов (чанков) документации
CREATE TABLE IF NOT EXISTS rag_1c.knowledge_chunks (
    chunk_id            BIGSERIAL PRIMARY KEY,
    source_id           UUID NOT NULL REFERENCES rag_1c.knowledge_sources(source_id) ON DELETE CASCADE,
    domain              rag_1c.knowledge_domain NOT NULL,
    heading_path        TEXT NOT NULL,
    chunk_index         INT NOT NULL,
    content             TEXT NOT NULL,
    exact_identifiers   TEXT[] NOT NULL DEFAULT '{}',
    embedding           vector(1024) NOT NULL,
    fts_doc             tsvector GENERATED ALWAYS AS (
        setweight(to_tsvector('russian', coalesce(heading_path, '')), 'A') ||
        setweight(to_tsvector('simple',  coalesce(heading_path, '')), 'A') ||
        setweight(to_tsvector('russian', coalesce(content, '')), 'B') ||
        setweight(to_tsvector('simple',  coalesce(content, '')), 'B')
    ) STORED
);

-- 6. Индексы для ускорения поиска
CREATE INDEX IF NOT EXISTS idx_chunks_domain ON rag_1c.knowledge_chunks (domain);
CREATE INDEX IF NOT EXISTS idx_chunks_source_order ON rag_1c.knowledge_chunks (source_id, chunk_index);
CREATE INDEX IF NOT EXISTS idx_chunks_identifiers_gin ON rag_1c.knowledge_chunks USING GIN (exact_identifiers);
CREATE INDEX IF NOT EXISTS idx_chunks_fts_gin ON rag_1c.knowledge_chunks USING GIN (fts_doc);

-- HNSW-индекс для косинусного расстояния векторов
CREATE INDEX IF NOT EXISTS idx_chunks_embedding_hnsw ON rag_1c.knowledge_chunks 
USING hnsw (embedding vector_cosine_ops) WITH (m = 16, ef_construction = 64);

-- 7. Таблица сигнатур платформенного API (защита от галлюцинаций методов BSL)
CREATE TABLE IF NOT EXISTS rag_1c.platform_api_signatures (
    api_id              BIGSERIAL PRIMARY KEY,
    context_or_object   TEXT NOT NULL,
    member_type         TEXT NOT NULL,
    name_ru             TEXT NOT NULL,
    name_en             TEXT,
    signature_syntax    TEXT NOT NULL,
    availability        TEXT NOT NULL,
    since_version       TEXT,
    description         TEXT NOT NULL,
    chunk_id            BIGINT REFERENCES rag_1c.knowledge_chunks(chunk_id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_api_lookup_ru ON rag_1c.platform_api_signatures (lower(context_or_object), lower(name_ru));
CREATE INDEX IF NOT EXISTS idx_api_trgm_ru ON rag_1c.platform_api_signatures USING GIN (name_ru gin_trgm_ops);

-- 8. Функция гибридного поиска с Reciprocal Rank Fusion (RRF)
CREATE OR REPLACE FUNCTION rag_1c.hybrid_search(
    p_query_text        TEXT,
    p_query_embedding   vector(1024),
    p_domains           rag_1c.knowledge_domain[],
    p_exact_terms       TEXT[] DEFAULT '{}',
    p_top_k             INT DEFAULT 8,
    p_rrf_k             INT DEFAULT 60
)
RETURNS TABLE (
    chunk_id            BIGINT,
    domain              rag_1c.knowledge_domain,
    book_title          TEXT,
    file_name           TEXT,
    heading_path        TEXT,
    content             TEXT,
    exact_identifiers   TEXT[],
    rrf_score           FLOAT8
) LANGUAGE plpgsql STABLE AS $$
DECLARE
    v_ru_query tsquery;
    v_simple_query tsquery;
    v_has_ru boolean;
    v_has_simple boolean;
BEGIN
    v_ru_query := websearch_to_tsquery('russian', coalesce(p_query_text, ''));
    v_simple_query := websearch_to_tsquery('simple', coalesce(p_query_text, ''));

    v_has_ru := numnode(v_ru_query) > 0;
    v_has_simple := numnode(v_simple_query) > 0;

    RETURN QUERY
    WITH vector_candidates AS (
        SELECT 
            c.chunk_id,
            row_number() OVER (ORDER BY c.embedding <=> p_query_embedding) AS vec_rank
        FROM rag_1c.knowledge_chunks c
        WHERE c.domain = ANY(p_domains)
        ORDER BY c.embedding <=> p_query_embedding
        LIMIT (p_top_k * 4)
    ),
    fts_candidates AS (
        SELECT 
            c.chunk_id,
            row_number() OVER (
                ORDER BY 
                    (CASE WHEN p_exact_terms <> '{}' AND c.exact_identifiers && p_exact_terms THEN 10.0::float8 ELSE 0.0::float8 END) +
                    (CASE WHEN v_has_ru THEN ts_rank_cd(c.fts_doc, v_ru_query)::float8 ELSE 0.0::float8 END) +
                    (CASE WHEN v_has_simple THEN ts_rank_cd(c.fts_doc, v_simple_query)::float8 ELSE 0.0::float8 END) DESC
            ) AS fts_rank
        FROM rag_1c.knowledge_chunks c
        WHERE c.domain = ANY(p_domains)
          AND (
              (v_has_ru AND c.fts_doc @@ v_ru_query)
              OR (v_has_simple AND c.fts_doc @@ v_simple_query)
              OR (p_exact_terms <> '{}' AND c.exact_identifiers && p_exact_terms)
          )
        LIMIT (p_top_k * 4)
    ),
    fused AS (
        SELECT 
            coalesce(v.chunk_id, f.chunk_id) AS chunk_id,
            (coalesce(1.0::float8 / (p_rrf_k::float8 + v.vec_rank::float8), 0.0::float8) +
             coalesce(1.0::float8 / (p_rrf_k::float8 + f.fts_rank::float8), 0.0::float8))::float8 AS rrf_score
        FROM vector_candidates v
        FULL OUTER JOIN fts_candidates f ON v.chunk_id = f.chunk_id
    )
    SELECT 
        c.chunk_id,
        c.domain,
        s.book_title,
        s.file_name,
        c.heading_path,
        c.content,
        c.exact_identifiers,
        fused.rrf_score
    FROM fused
    JOIN rag_1c.knowledge_chunks c ON c.chunk_id = fused.chunk_id
    JOIN rag_1c.knowledge_sources s ON s.source_id = c.source_id
    ORDER BY fused.rrf_score DESC
    LIMIT p_top_k;
END;
$$;