"""Default-deny x86-64 filters for parsers with all resources preloaded."""
import ctypes

LOAD = 0x20
AND = 0x54
EQUAL = 0x15
RETURN = 0x06
KILL_PROCESS = 0x80000000
ALLOW = 0x7fff0000
X86_64 = 0xc000003e

# Linux x86-64 syscall numbers. Anything not listed is a fatal sandbox violation.
COMMON = {
    'close': 3, 'brk': 12, 'munmap': 11, 'mremap': 25, 'madvise': 28,
    'rt_sigaction': 13, 'rt_sigprocmask': 14, 'rt_sigreturn': 15,
    'exit': 60, 'exit_group': 231, 'sigaltstack': 131, 'futex': 202,
}
PDF_RUNTIME = {
    'getpid': 39, 'gettid': 186, 'getrusage': 98,
    'clock_gettime': 228, 'sched_yield': 24, 'getrandom': 318,
    'epoll_wait': 232, 'epoll_ctl': 233, 'epoll_pwait': 281, 'epoll_pwait2': 441,
    'set_robust_list': 273,
}


class Instruction(ctypes.Structure):
    _fields_ = [('code', ctypes.c_ushort), ('jt', ctypes.c_ubyte),
                ('jf', ctypes.c_ubyte), ('k', ctypes.c_uint)]


class Program(ctypes.Structure):
    _fields_ = [('len', ctypes.c_ushort), ('filter', ctypes.POINTER(Instruction))]


def section(number, checks):
    """Check scalar, 32-bit syscall arguments and return on a match."""
    body = []
    for offset, mask, choices in checks:
        body.append((LOAD, 0, 0, offset))
        if mask is not None:
            body.append((AND, 0, 0, mask))
        for idx, choice in enumerate(choices):
            body.append((EQUAL, len(choices) - idx, 0, choice))
        body.append((RETURN, 0, 0, KILL_PROCESS))
    body.append((RETURN, 0, 0, ALLOW))
    return [(EQUAL, 0, len(body), number), *body]


def build_allowlist(profile):
    if profile not in ('docx', 'pdf'):
        raise ValueError('PARSER_SANDBOX_UNAVAILABLE')
    instructions = [(LOAD,0,0,4), (EQUAL,1,0,X86_64),
                    (RETURN,0,0,KILL_PROCESS), (LOAD,0,0,0)]
    # PDF.js uses libuv's already-open internal event handles in addition to stdio.
    # After install no syscall can acquire a file, network socket or process handle.
    read_checks = [(16, None, (0,))] if profile == 'docx' else []
    write_checks = [(16, None, (1, 2))] if profile == 'docx' else []
    instructions.extend(section(0,read_checks))
    instructions.extend(section(1,write_checks))
    # Non-executable private anonymous allocations only. No file mapping.
    instructions.extend(section(9,[(32, 0x4, (0,)), (40, 0x2f, (0x22,))]))
    instructions.extend(section(10,[(32, 0x4, (0,))]))
    calls = dict(COMMON)
    if profile == 'pdf':
        # glibc pthread_create with shared address space, signals and descriptors.
        # The exact flags have no exit signal or namespace bits. Fork/clone3 are denied.
        instructions.extend(section(56,[(16,None,(0x3d0f00,)), (20,None,(0,))]))
        # libuv names the new interpreter thread. All other prctl operations remain denied.
        instructions.extend(section(157,[(16,None,(15,))]))
        calls.update(PDF_RUNTIME)
    for syscall in calls.values():
        instructions.extend(section(syscall,[]))
    instructions.append((RETURN,0,0,KILL_PROCESS))
    return instructions


def apply_filter(libc, instructions):
    array = (Instruction * len(instructions))(*instructions)
    program = Program(len(array),array)
    # SECCOMP_SET_MODE_FILTER | SECCOMP_FILTER_FLAG_TSYNC. Positive TIDs indicate failure.
    if libc.syscall(317, 1, 1, ctypes.byref(program)) != 0:
        raise ValueError('PARSER_SANDBOX_UNAVAILABLE')


def pdf_header():
    lines = ['/* Generated from seccomp_policy.py. */', 'static struct sock_filter instructions[] = {']
    lines.extend('    {%#x, %d, %d, %#xu},' % row for row in build_allowlist('pdf'))
    lines += ['};','']
    return '\n'.join(lines)
