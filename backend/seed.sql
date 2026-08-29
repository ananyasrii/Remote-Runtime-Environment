INSERT INTO problems (
    title,
    description,
    time_limit_ms,
    memory_limit_mb
)
VALUES (
    'Sum',
    'Read two integers and print their sum.',
    2000,
    128
);
INSERT INTO test_cases (
    problem_id,
    input,
    expected_output,
    is_hidden
)
VALUES
    (1, '2 3', '5', FALSE),
    (1, '3 7', '10', FALSE),
    (1, '70 85', '155', FALSE);