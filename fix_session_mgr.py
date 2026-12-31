import re

files = [
    'src/session/agent-session-methods.unit.test.ts',
    'src/session/agent-session-more.unit.test.ts',
    'src/session/agent-session.unit.test.ts',
]

for f in files:
    with open(f, 'r') as fh:
        content = fh.read()
    
    old = content
    
    # Pattern: const sessionManager = { ... } on multiple lines
    # Find "const sessionManager = {" and add "as any" before the closing "};"
    # Actually simpler: find each "const sessionManager = {" and add "as any" before its closing "};"
    
    # Let's do it differently: find const sessionManager = { ... } blocks and add as any
    # But multiline regex is complex. Let's just handle the simple cases first.
    
    # Pattern 1: const sessionManager = { ... }; -> const sessionManager = {...} as any;
    # Find lines starting with "const sessionManager = {"
    
    new_content = []
    lines = content.split('\n')
    new_lines = []
    i = 0
    while i < len(lines):
        line = lines[i]
        if re.match(r'const\s+sessionManager\s*=\s*\{', line):
            # Find the closing }
            j = i
            brace_count = 0
            while j < len(lines):
                brace_count += lines[j].count('{') - lines[j].count('}')
                j += 1
                if brace_count == 0:
                    break
            # Now lines[j-1] is the line with closing }
            # Insert ' as any' before the ; on that line
            if lines[j-1].strip().endswith('}'):
                lines[j-1] = lines[j-1].rstrip() + ' as any'
            i = j
        else:
            new_lines.append(line)
            i += 1
    
    if content != '\n'.join(new_lines):
        with open(f, 'w') as fh:
            fh.write('\n'.join(new_lines))
        print(f'Fixed {f}')
    else:
        print(f'No changes in {f}')