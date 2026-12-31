import re

# Fix session-manager test errors
files_to_fix = {
    'src/session/agent-session-events.branches.test.ts': [
        ('const sessionManager = {', 'const sessionManager: any = {'),
    ],
}

for f in files_to_fix:
    with open(f) as fh:
        content = fh.read()
    old = content
    for pattern, replacement in files_to_fix[f]:
        content = content.replace(pattern, replacement)
    if content != old:
        with open(f, 'w') as fh:
            fh.write(content)
        print(f'Fixed {f}')
    else:
        print(f'No changes in {f}')