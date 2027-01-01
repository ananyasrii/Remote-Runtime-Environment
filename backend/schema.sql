CREATE TABLE problems (
    id BIGSERIAL PRIMARY KEY,
    title VARCHAR(200) NOT NULL,
    description TEXT,
    time_limit_ms INTEGER NOT NULL DEFAULT 2000,
    memory_limit_mb INTEGER NOT NULL DEFAULT 128,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE test_cases (
    id BIGSERIAL PRIMARY KEY,
    problem_id BIGINT NOT NULL
        REFERENCES problems(id)
        ON DELETE CASCADE,
    input TEXT NOT NULL,
    expected_output TEXT NOT NULL,
    is_hidden BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (submission_id, test_case_id)
);
);

CREATE TABLE submissions (
    id BIGSERIAL PRIMARY KEY,
    job_id VARCHAR(100) UNIQUE NOT NULL,
    problem_id BIGINT NOT NULL
        REFERENCES problems(id),
    source_code TEXT NOT NULL,
    status VARCHAR(50) NOT NULL,
    execution_time_ms INTEGER,
    memory_used_kb INTEGER,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    completed_at TIMESTAMP,
    compile_output TEXT
);

CREATE TABLE test_results (
    id BIGSERIAL PRIMARY KEY,
    submission_id BIGINT NOT NULL
        REFERENCES submissions(id)
        ON DELETE CASCADE,
    test_case_id BIGINT NOT NULL
        REFERENCES test_cases(id),
    verdict VARCHAR(50) NOT NULL,
    execution_time_ms INTEGER,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX idx_test_cases_problem_id
ON test_cases(problem_id);

CREATE INDEX idx_submissions_problem_id
ON submissions(problem_id);

CREATE INDEX idx_test_results_submission_id
ON test_results(submission_id);