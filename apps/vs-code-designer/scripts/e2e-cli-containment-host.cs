using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;

public static class E2eCliContainmentHost
{
    private const uint CREATE_SUSPENDED = 0x00000004;
    private const uint STARTF_USESTDHANDLES = 0x00000100;
    private const uint JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x00002000;
    private const uint PROCESS_QUERY_LIMITED_INFORMATION = 0x00001000;
    private const uint PROCESS_QUERY_INFORMATION = 0x00000400;
    private const uint PROCESS_VM_READ = 0x00000010;
    private const int JobObjectBasicAccountingInformation = 1;
    private const int JobObjectBasicProcessIdList = 3;
    private const int JobObjectExtendedLimitInformation = 9;
    private const int ProcessBasicInformation = 0;
    private const int ProcessCommandLineInformation = 60;
    private const uint INFINITE = 0xffffffff;
    private const uint WAIT_TIMEOUT = 258;

    [StructLayout(LayoutKind.Sequential)]
    private struct SECURITY_ATTRIBUTES
    {
        public int nLength;
        public IntPtr lpSecurityDescriptor;
        public int bInheritHandle;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct STARTUPINFO
    {
        public int cb;
        public string lpReserved;
        public string lpDesktop;
        public string lpTitle;
        public uint dwX;
        public uint dwY;
        public uint dwXSize;
        public uint dwYSize;
        public uint dwXCountChars;
        public uint dwYCountChars;
        public uint dwFillAttribute;
        public uint dwFlags;
        public short wShowWindow;
        public short cbReserved2;
        public IntPtr lpReserved2;
        public IntPtr hStdInput;
        public IntPtr hStdOutput;
        public IntPtr hStdError;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct PROCESS_INFORMATION
    {
        public IntPtr hProcess;
        public IntPtr hThread;
        public uint dwProcessId;
        public uint dwThreadId;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct JOBOBJECT_BASIC_LIMIT_INFORMATION
    {
        public long PerProcessUserTimeLimit;
        public long PerJobUserTimeLimit;
        public uint LimitFlags;
        public UIntPtr MinimumWorkingSetSize;
        public UIntPtr MaximumWorkingSetSize;
        public uint ActiveProcessLimit;
        public UIntPtr Affinity;
        public uint PriorityClass;
        public uint SchedulingClass;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct IO_COUNTERS
    {
        public ulong ReadOperationCount;
        public ulong WriteOperationCount;
        public ulong OtherOperationCount;
        public ulong ReadTransferCount;
        public ulong WriteTransferCount;
        public ulong OtherTransferCount;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION
    {
        public JOBOBJECT_BASIC_LIMIT_INFORMATION BasicLimitInformation;
        public IO_COUNTERS IoInfo;
        public UIntPtr ProcessMemoryLimit;
        public UIntPtr JobMemoryLimit;
        public UIntPtr PeakProcessMemoryUsed;
        public UIntPtr PeakJobMemoryUsed;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct JOBOBJECT_BASIC_ACCOUNTING_INFORMATION
    {
        public long TotalUserTime;
        public long TotalKernelTime;
        public long ThisPeriodTotalUserTime;
        public long ThisPeriodTotalKernelTime;
        public uint TotalPageFaultCount;
        public uint TotalProcesses;
        public uint ActiveProcesses;
        public uint TotalTerminatedProcesses;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct UNICODE_STRING
    {
        public ushort Length;
        public ushort MaximumLength;
        public IntPtr Buffer;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct PROCESS_BASIC_INFORMATION
    {
        public IntPtr Reserved1;
        public IntPtr PebBaseAddress;
        public IntPtr Reserved2_0;
        public IntPtr Reserved2_1;
        public IntPtr UniqueProcessId;
        public IntPtr InheritedFromUniqueProcessId;
    }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool CreateProcess(
        string lpApplicationName,
        string lpCommandLine,
        ref SECURITY_ATTRIBUTES lpProcessAttributes,
        ref SECURITY_ATTRIBUTES lpThreadAttributes,
        bool bInheritHandles,
        uint dwCreationFlags,
        IntPtr lpEnvironment,
        string lpCurrentDirectory,
        ref STARTUPINFO lpStartupInfo,
        out PROCESS_INFORMATION lpProcessInformation);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr CreateJobObject(IntPtr lpJobAttributes, string lpName);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool ReadProcessMemory(
        IntPtr hProcess,
        IntPtr lpBaseAddress,
        byte[] lpBuffer,
        int dwSize,
        out IntPtr lpNumberOfBytesRead);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool SetInformationJobObject(IntPtr hJob, int infoClass, IntPtr lpInfo, uint cbInfo);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool AssignProcessToJobObject(IntPtr hJob, IntPtr hProcess);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern uint ResumeThread(IntPtr hThread);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern uint WaitForSingleObject(IntPtr hHandle, uint milliseconds);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool GetExitCodeProcess(IntPtr hProcess, out uint exitCode);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool QueryInformationJobObject(IntPtr hJob, int infoClass, IntPtr lpInfo, uint cbInfo, out uint returnLength);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool TerminateJobObject(IntPtr hJob, uint exitCode);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool TerminateProcess(IntPtr hProcess, uint exitCode);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr OpenProcess(uint desiredAccess, bool inheritHandle, uint processId);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool QueryFullProcessImageName(IntPtr process, uint flags, StringBuilder executablePath, ref uint size);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool IsProcessInJob(IntPtr process, IntPtr job, out bool result);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool GetProcessTimes(
        IntPtr process,
        out long creationTime,
        out long exitTime,
        out long kernelTime,
        out long userTime);

    [DllImport("iphlpapi.dll", SetLastError = true)]
    private static extern uint GetExtendedTcpTable(IntPtr table, ref uint size, bool order, uint family, uint tableClass, uint reserved);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool ProcessIdToSessionId(uint processId, out uint sessionId);

    [DllImport("shell32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern IntPtr CommandLineToArgvW(string commandLine, out int argumentCount);

    [DllImport("kernel32.dll")]
    private static extern IntPtr LocalFree(IntPtr memory);

    [DllImport("ntdll.dll")]
    private static extern int NtQueryInformationProcess(
        IntPtr process,
        int processInformationClass,
        IntPtr processInformation,
        uint processInformationLength,
        out uint returnLength);

    [DllImport("kernel32.dll")]
    private static extern IntPtr GetStdHandle(int nStdHandle);

    [DllImport("kernel32.dll")]
    private static extern bool CloseHandle(IntPtr hObject);

    private static string Quote(string value)
    {
        if (value.Length > 0 && value.IndexOfAny(new[] { ' ', '\t', '\n', '\v', '"' }) < 0)
        {
            return value;
        }
        var result = new StringBuilder("\"");
        var backslashes = 0;
        foreach (var character in value)
        {
            if (character == '\\')
            {
                backslashes++;
                continue;
            }
            if (character == '"')
            {
                result.Append('\\', backslashes * 2 + 1);
                result.Append('"');
                backslashes = 0;
                continue;
            }
            result.Append('\\', backslashes);
            backslashes = 0;
            result.Append(character);
        }
        result.Append('\\', backslashes * 2);
        result.Append('"');
        return result.ToString();
    }

    private static uint ActiveProcesses(IntPtr job)
    {
        var size = Marshal.SizeOf(typeof(JOBOBJECT_BASIC_ACCOUNTING_INFORMATION));
        var pointer = Marshal.AllocHGlobal(size);
        try
        {
            uint returned;
            if (!QueryInformationJobObject(job, JobObjectBasicAccountingInformation, pointer, (uint)size, out returned))
            {
                throw new InvalidOperationException("QueryInformationJobObject failed: " + Marshal.GetLastWin32Error());
            }
            return ((JOBOBJECT_BASIC_ACCOUNTING_INFORMATION)Marshal.PtrToStructure(
                pointer,
                typeof(JOBOBJECT_BASIC_ACCOUNTING_INFORMATION))).ActiveProcesses;
        }
        finally
        {
            Marshal.FreeHGlobal(pointer);
        }
    }

    private static List<uint> ActiveProcessIds(IntPtr job)
    {
        const int capacity = 1024;
        var headerSize = sizeof(uint) * 2;
        var size = headerSize + capacity * IntPtr.Size;
        var pointer = Marshal.AllocHGlobal(size);
        try
        {
            uint returned;
            if (!QueryInformationJobObject(job, JobObjectBasicProcessIdList, pointer, (uint)size, out returned))
            {
                throw new InvalidOperationException("QueryInformationJobObject process list failed: " + Marshal.GetLastWin32Error());
            }
            var listed = Marshal.ReadInt32(pointer, sizeof(uint));
            if (listed < 0 || listed > capacity)
            {
                throw new InvalidOperationException("Job process list exceeded its bounded diagnostic capacity");
            }
            var processes = new List<uint>(listed);
            for (var index = 0; index < listed; index++)
            {
                var processId = Marshal.ReadIntPtr(pointer, headerSize + index * IntPtr.Size).ToInt64();
                if (processId > 0 && processId <= uint.MaxValue)
                {
                    processes.Add((uint)processId);
                }
            }
            return processes;
        }
        finally
        {
            Marshal.FreeHGlobal(pointer);
        }
    }

    private static string JsonString(string value)
    {
        if (value == null)
        {
            return "null";
        }
        var result = new StringBuilder("\"");
        foreach (var character in value)
        {
            switch (character)
            {
                case '"': result.Append("\\\""); break;
                case '\\': result.Append("\\\\"); break;
                case '\b': result.Append("\\b"); break;
                case '\f': result.Append("\\f"); break;
                case '\n': result.Append("\\n"); break;
                case '\r': result.Append("\\r"); break;
                case '\t': result.Append("\\t"); break;
                default:
                    if (character < 0x20)
                    {
                        result.Append("\\u").Append(((int)character).ToString("x4"));
                    }
                    else
                    {
                        result.Append(character);
                    }
                    break;
            }
        }
        return result.Append('"').ToString();
    }

    private static string QueryProcessCommandLine(IntPtr process)
    {
        uint required;
        NtQueryInformationProcess(process, ProcessCommandLineInformation, IntPtr.Zero, 0, out required);
        if (required == 0 || required > 1024 * 1024)
        {
            return "";
        }
        var pointer = Marshal.AllocHGlobal((int)required);
        try
        {
            uint returned;
            var status = NtQueryInformationProcess(process, ProcessCommandLineInformation, pointer, required, out returned);
            if (status < 0)
            {
                return "";
            }
            var commandLine = (UNICODE_STRING)Marshal.PtrToStructure(pointer, typeof(UNICODE_STRING));
            return commandLine.Buffer == IntPtr.Zero ? "" : Marshal.PtrToStringUni(commandLine.Buffer, commandLine.Length / 2);
        }
        finally
        {
            Marshal.FreeHGlobal(pointer);
        }
    }

    private static string Sha256(string value)
    {
        using (var hash = SHA256.Create())
        {
            var bytes = hash.ComputeHash(Encoding.UTF8.GetBytes(value ?? ""));
            var result = new StringBuilder(bytes.Length * 2);
            foreach (var valueByte in bytes)
            {
                result.Append(valueByte.ToString("x2"));
            }
            return result.ToString();
        }
    }

    private static List<string> ParseCommandLine(string commandLine)
    {
        var arguments = new List<string>();
        if (String.IsNullOrEmpty(commandLine))
        {
            return arguments;
        }
        int argumentCount;
        var pointer = CommandLineToArgvW(commandLine, out argumentCount);
        if (pointer == IntPtr.Zero)
        {
            return arguments;
        }
        try
        {
            for (var index = 0; index < argumentCount && index < 256; index++)
            {
                arguments.Add(Marshal.PtrToStringUni(Marshal.ReadIntPtr(pointer, index * IntPtr.Size)) ?? "");
            }
        }
        finally
        {
            LocalFree(pointer);
        }
        return arguments;
    }

    private static string JsonStringArray(List<string> values)
    {
        var result = new StringBuilder("[");
        for (var index = 0; index < values.Count; index++)
        {
            if (index > 0)
            {
                result.Append(',');
            }
            result.Append(JsonString(values[index]));
        }
        return result.Append(']').ToString();
    }

    private static bool SafeOwnedPath(string value)
    {
        if (String.IsNullOrEmpty(value) || !Path.IsPathRooted(value))
        {
            return false;
        }
        string full;
        try
        {
            full = Path.GetFullPath(value).TrimEnd(Path.DirectorySeparatorChar) + Path.DirectorySeparatorChar;
        }
        catch
        {
            return false;
        }
        foreach (var rootValue in new[] {
            Environment.GetEnvironmentVariable("LA_E2E_CLI_EXTENSIONS_DIR"),
            Environment.GetEnvironmentVariable("LA_E2E_RUNTIME_DEPS_ROOT"),
            Environment.GetEnvironmentVariable("SystemRoot"),
            Environment.GetEnvironmentVariable("ProgramFiles")
        })
        {
            if (String.IsNullOrEmpty(rootValue)) continue;
            string root;
            try
            {
                root = Path.GetFullPath(rootValue).TrimEnd(Path.DirectorySeparatorChar) + Path.DirectorySeparatorChar;
            }
            catch
            {
                continue;
            }
            if (full.StartsWith(root, StringComparison.OrdinalIgnoreCase))
            {
                return true;
            }
        }
        return false;
    }

    private static string ProcessCurrentDirectory(uint processId)
    {
        var process = OpenProcess(PROCESS_QUERY_INFORMATION | PROCESS_VM_READ, false, processId);
        if (process == IntPtr.Zero) return "";
        try
        {
            var size = Marshal.SizeOf(typeof(PROCESS_BASIC_INFORMATION));
            var pointer = Marshal.AllocHGlobal(size);
            try
            {
                uint returned;
                if (NtQueryInformationProcess(process, ProcessBasicInformation, pointer, (uint)size, out returned) < 0) return "";
                var information = (PROCESS_BASIC_INFORMATION)Marshal.PtrToStructure(pointer, typeof(PROCESS_BASIC_INFORMATION));
                var processParametersBytes = new byte[IntPtr.Size];
                IntPtr bytesRead;
                var processParametersAddress = IntPtr.Add(information.PebBaseAddress, IntPtr.Size == 8 ? 0x20 : 0x10);
                if (!ReadProcessMemory(
                    process,
                    processParametersAddress,
                    processParametersBytes,
                    processParametersBytes.Length,
                    out bytesRead) || bytesRead.ToInt64() != processParametersBytes.Length)
                    return "";
                var processParameters = IntPtr.Size == 8
                    ? new IntPtr(BitConverter.ToInt64(processParametersBytes, 0))
                    : new IntPtr(BitConverter.ToInt32(processParametersBytes, 0));
                var unicodeSize = IntPtr.Size == 8 ? 16 : 8;
                var currentDirectoryBytes = new byte[unicodeSize];
                var currentDirectoryAddress = IntPtr.Add(processParameters, IntPtr.Size == 8 ? 0x38 : 0x24);
                if (!ReadProcessMemory(
                    process,
                    currentDirectoryAddress,
                    currentDirectoryBytes,
                    currentDirectoryBytes.Length,
                    out bytesRead) || bytesRead.ToInt64() != currentDirectoryBytes.Length)
                    return "";
                var length = BitConverter.ToUInt16(currentDirectoryBytes, 0);
                if (length == 0 || length > 32766 || (length & 1) != 0) return "";
                var buffer = IntPtr.Size == 8
                    ? new IntPtr(BitConverter.ToInt64(currentDirectoryBytes, 8))
                    : new IntPtr(BitConverter.ToInt32(currentDirectoryBytes, 4));
                var pathBytes = new byte[length];
                if (!ReadProcessMemory(process, buffer, pathBytes, pathBytes.Length, out bytesRead) ||
                    bytesRead.ToInt64() != pathBytes.Length)
                    return "";
                return Encoding.Unicode.GetString(pathBytes).TrimEnd('\0');
            }
            finally
            {
                Marshal.FreeHGlobal(pointer);
            }
        }
        finally
        {
            CloseHandle(process);
        }
    }

    private static string ResolveSafeScriptArgument(string argument, string currentDirectory)
    {
        if (!Path.GetExtension(argument).Equals(".ps1", StringComparison.OrdinalIgnoreCase)) return "";
        try
        {
            string resolved;
            if (Path.IsPathRooted(argument))
            {
                resolved = Path.GetFullPath(argument);
                if (!String.Equals(resolved, argument, StringComparison.Ordinal)) return "";
            }
            else
            {
                if (String.IsNullOrEmpty(currentDirectory) ||
                    !String.Equals(Path.GetFileName(argument), argument, StringComparison.Ordinal))
                    return "";
                resolved = Path.GetFullPath(Path.Combine(currentDirectory, argument));
            }
            return SafeOwnedPath(resolved) ? resolved : "";
        }
        catch
        {
            return "";
        }
    }

    private static bool TryParseDotNetInstallCommand(
        List<string> arguments,
        out string scriptPath,
        out string installDirPath,
        out string runtimeState,
        out string architectureState)
    {
        scriptPath = "";
        installDirPath = "";
        runtimeState = "missing";
        architectureState = "missing";
        if (arguments.Count != 8 ||
            !arguments[1].Equals("-NoProfile", StringComparison.OrdinalIgnoreCase) ||
            !arguments[2].Equals("-NonInteractive", StringComparison.OrdinalIgnoreCase) ||
            !arguments[3].Equals("-NoLogo", StringComparison.OrdinalIgnoreCase) ||
            !arguments[4].Equals("-ExecutionPolicy", StringComparison.OrdinalIgnoreCase) ||
            !arguments[5].Equals("Bypass", StringComparison.OrdinalIgnoreCase) ||
            !arguments[6].Equals("-Command", StringComparison.OrdinalIgnoreCase))
            return false;

        const string tlsPreamble =
            "[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12";
        var pattern = "^& \\{ " + Regex.Escape(tlsPreamble) +
            @"; & '(?<script>(?:''|[^'])+)' -InstallDir '(?<install>(?:''|[^'])+)' " +
            @"-Version (?<version>[0-9]+\.[0-9]+\.[0-9]+(?:[-+][0-9A-Za-z.-]+)?) -Verbose" +
            @"(?: -Runtime (?<runtime>dotnet|aspnetcore))?" +
            @"(?: -Architecture (?<architecture>x64|x86|arm|arm64))? \}$";
        var match = Regex.Match(arguments[7], pattern, RegexOptions.CultureInvariant);
        if (!match.Success)
            return false;

        var scriptCandidate = match.Groups["script"].Value.Replace("''", "'");
        var installCandidate = match.Groups["install"].Value.Replace("''", "'");
        try
        {
            if (!Path.IsPathRooted(scriptCandidate) ||
                !Path.GetExtension(scriptCandidate).Equals(".ps1", StringComparison.OrdinalIgnoreCase) ||
                !String.Equals(Path.GetFullPath(scriptCandidate), scriptCandidate, StringComparison.Ordinal) ||
                !SafeOwnedPath(scriptCandidate) ||
                !Path.IsPathRooted(installCandidate) ||
                !String.Equals(Path.GetFullPath(installCandidate), installCandidate, StringComparison.Ordinal) ||
                !SafeOwnedPath(installCandidate))
                return false;
        }
        catch
        {
            return false;
        }

        scriptPath = scriptCandidate;
        installDirPath = installCandidate;
        runtimeState = match.Groups["runtime"].Success ? match.Groups["runtime"].Value : "missing";
        architectureState = match.Groups["architecture"].Success ? match.Groups["architecture"].Value : "missing";
        return true;
    }

    private static string SafePowerShellShape(List<string> arguments, string currentDirectory)
    {
        if (arguments.Count == 0 ||
            !Path.GetFileName(arguments[0]).Equals("powershell.exe", StringComparison.OrdinalIgnoreCase))
            return "{}";
        var fileCount = 0;
        var installDirCount = 0;
        var commandCount = 0;
        var encodedCommandCount = 0;
        var encodedArgumentsCount = 0;
        var noExit = false;
        var noProfile = false;
        var nonInteractive = false;
        var noLogo = false;
        var executionPolicyCount = 0;
        var executionPolicyBypass = false;
        var filePath = "";
        var installDirPath = "";
        for (var index = 1; index < arguments.Count; index++)
        {
            var argument = arguments[index];
            if (argument.Equals("-NoProfile", StringComparison.OrdinalIgnoreCase)) noProfile = true;
            else if (argument.Equals("-NonInteractive", StringComparison.OrdinalIgnoreCase)) nonInteractive = true;
            else if (argument.Equals("-NoLogo", StringComparison.OrdinalIgnoreCase)) noLogo = true;
            else if (argument.Equals("-NoExit", StringComparison.OrdinalIgnoreCase)) noExit = true;
            else if (argument.Equals("-Command", StringComparison.OrdinalIgnoreCase)) commandCount++;
            else if (argument.Equals("-EncodedCommand", StringComparison.OrdinalIgnoreCase)) encodedCommandCount++;
            else if (argument.Equals("-EncodedArguments", StringComparison.OrdinalIgnoreCase)) encodedArgumentsCount++;
            else if (argument.Equals("-ExecutionPolicy", StringComparison.OrdinalIgnoreCase))
            {
                executionPolicyCount++;
                if (index + 1 < arguments.Count)
                    executionPolicyBypass = arguments[++index].Equals("Bypass", StringComparison.OrdinalIgnoreCase);
            }
            else if (argument.Equals("-File", StringComparison.OrdinalIgnoreCase) && index + 1 < arguments.Count)
            {
                fileCount++;
                filePath = ResolveSafeScriptArgument(arguments[++index], currentDirectory);
            }
            else if (argument.Equals("-InstallDir", StringComparison.OrdinalIgnoreCase) && index + 1 < arguments.Count)
            {
                installDirCount++;
                var candidate = arguments[++index];
                try
                {
                    if (Path.IsPathRooted(candidate) &&
                        String.Equals(Path.GetFullPath(candidate), candidate, StringComparison.Ordinal) &&
                        SafeOwnedPath(candidate))
                        installDirPath = candidate;
                }
                catch
                {
                    installDirPath = "";
                }
            }
        }
        var modeCount = (fileCount > 0 ? 1 : 0) +
            (commandCount > 0 ? 1 : 0) +
            (encodedCommandCount > 0 ? 1 : 0) +
            (encodedArgumentsCount > 0 ? 1 : 0);
        var mode = modeCount > 1
            ? "conflicting"
            : fileCount > 0 ? "file"
            : commandCount > 0 ? "command"
            : encodedCommandCount > 0 ? "encoded-command"
            : encodedArgumentsCount > 0 ? "encoded-arguments"
            : "none";
        var executionPolicyState = executionPolicyCount == 0
            ? "missing"
            : executionPolicyCount > 1 ? "duplicate"
            : executionPolicyBypass ? "bypass"
            : "other";
        var fileOrdered = arguments.Count == 9 &&
            arguments[1].Equals("-NoProfile", StringComparison.OrdinalIgnoreCase) &&
            arguments[2].Equals("-NonInteractive", StringComparison.OrdinalIgnoreCase) &&
            arguments[3].Equals("-ExecutionPolicy", StringComparison.OrdinalIgnoreCase) &&
            arguments[4].Equals("Bypass", StringComparison.OrdinalIgnoreCase) &&
            arguments[5].Equals("-File", StringComparison.OrdinalIgnoreCase) &&
            arguments[7].Equals("-InstallDir", StringComparison.OrdinalIgnoreCase);
        string commandScriptPath;
        string commandInstallDirPath;
        string runtimeState;
        string architectureState;
        var commandOrdered = TryParseDotNetInstallCommand(
            arguments,
            out commandScriptPath,
            out commandInstallDirPath,
            out runtimeState,
            out architectureState);
        var ordered = fileOrdered || commandOrdered;
        var forbidden = noExit ||
            encodedCommandCount > 0 ||
            encodedArgumentsCount > 0 ||
            (mode == "file" && !fileOrdered) ||
            (mode == "command" && !commandOrdered) ||
            (mode != "file" && mode != "command");
        var expectedArguments = ordered ? 9 : 0;
        if (commandOrdered) expectedArguments = 8;
        return "{\"mode\":" + JsonString(mode) +
            ",\"noProfile\":" + (noProfile ? "true" : "false") +
            ",\"nonInteractive\":" + (nonInteractive ? "true" : "false") +
            ",\"noLogo\":" + (noLogo ? "true" : "false") +
            ",\"noExit\":" + (noExit ? "true" : "false") +
            ",\"executionPolicyState\":" + JsonString(executionPolicyState) +
            ",\"fileCount\":" + fileCount +
            ",\"installDirCount\":" + installDirCount +
            ",\"filePath\":" + JsonString(filePath) +
            ",\"installDirPath\":" + JsonString(installDirPath) +
            ",\"ordered\":" + (ordered ? "true" : "false") +
            ",\"forbiddenMode\":" + (forbidden ? "true" : "false") +
            ",\"unexpectedArgumentCount\":" + (arguments.Count - expectedArguments) +
            ",\"dotnetInstallCommand\":" +
                (mode == "command"
                    ? "{\"tls12Preamble\":" + (commandOrdered ? "true" : "false") +
                      ",\"callOperatorCount\":" + (commandOrdered ? "2" : "0") +
                      ",\"scriptPath\":" + JsonString(commandScriptPath) +
                      ",\"installDirPath\":" + JsonString(commandInstallDirPath) +
                      ",\"versionState\":" + JsonString(commandOrdered ? "valid" : "unavailable") +
                      ",\"verboseCount\":" + (commandOrdered ? "1" : "0") +
                      ",\"runtimeState\":" + JsonString(runtimeState) +
                      ",\"architectureState\":" + JsonString(architectureState) +
                      ",\"ordered\":" + (commandOrdered ? "true" : "false") +
                      ",\"unexpectedTokenCount\":" + (commandOrdered ? "0" : "1") + "}"
                    : "null") +
            "}";
    }

    private static string SafeCommandSummary(string commandLine, string currentDirectory)
    {
        var arguments = ParseCommandLine(commandLine);
        var safeMarkers = new List<string>();
        var moduleBasenames = new List<string>();
        var scriptPaths = new List<string>();
        var payloadPaths = new List<string>();
        foreach (var argument in arguments)
        {
            if (safeMarkers.Count < 16 &&
                (argument.StartsWith("--type=", StringComparison.Ordinal) ||
                 argument.StartsWith("--utility-sub-type=", StringComparison.Ordinal) ||
                 argument == "--ms-enable-electron-run-as-node" ||
                 argument == "--stateless-variables-lifecycle" ||
                 argument == "--extensionDevelopmentPath"))
            {
                safeMarkers.Add(argument);
            }
            if (moduleBasenames.Count >= 16)
            {
                continue;
            }
            // Non-path arguments (for example Node -e source text) may contain
            // characters Path rejects. They still belong to the full command
            // hash; they are not script/module path evidence.
            if (argument.IndexOfAny(Path.GetInvalidPathChars()) >= 0)
            {
                continue;
            }
            var extension = Path.GetExtension(argument);
            if (extension.Equals(".js", StringComparison.OrdinalIgnoreCase) ||
                extension.Equals(".cjs", StringComparison.OrdinalIgnoreCase) ||
                extension.Equals(".mjs", StringComparison.OrdinalIgnoreCase) ||
                extension.Equals(".dll", StringComparison.OrdinalIgnoreCase) ||
                extension.Equals(".ps1", StringComparison.OrdinalIgnoreCase) ||
                extension.Equals(".exe", StringComparison.OrdinalIgnoreCase))
            {
                var basename = Path.GetFileName(argument);
                if (!String.IsNullOrEmpty(basename) && basename.Length <= 128 && !moduleBasenames.Contains(basename))
                {
                    moduleBasenames.Add(basename);
                }
            }
            var scriptPath = ResolveSafeScriptArgument(argument, currentDirectory);
            if (!String.IsNullOrEmpty(scriptPath) && scriptPaths.Count < 4)
            {
                scriptPaths.Add(scriptPath);
                if (payloadPaths.Count < 16 && !payloadPaths.Contains(scriptPath)) payloadPaths.Add(scriptPath);
            }
            if (payloadPaths.Count < 16 && SafeOwnedPath(argument) && !payloadPaths.Contains(argument))
            {
                payloadPaths.Add(argument);
            }
        }
        string commandScriptPath;
        string commandInstallDirPath;
        string runtimeState;
        string architectureState;
        if (TryParseDotNetInstallCommand(
            arguments,
            out commandScriptPath,
            out commandInstallDirPath,
            out runtimeState,
            out architectureState))
        {
            var basename = Path.GetFileName(commandScriptPath);
            if (!String.IsNullOrEmpty(basename) && !moduleBasenames.Contains(basename)) moduleBasenames.Add(basename);
            if (!scriptPaths.Contains(commandScriptPath)) scriptPaths.Add(commandScriptPath);
            if (!payloadPaths.Contains(commandScriptPath)) payloadPaths.Add(commandScriptPath);
            if (!payloadPaths.Contains(commandInstallDirPath)) payloadPaths.Add(commandInstallDirPath);
        }
        return "{\"argumentCount\":" + arguments.Count +
            ",\"safeMarkers\":" + JsonStringArray(safeMarkers) +
            ",\"scriptOrModuleBasenames\":" + JsonStringArray(moduleBasenames) +
            ",\"scriptPaths\":" + JsonStringArray(scriptPaths) +
            ",\"payloadPaths\":" + JsonStringArray(payloadPaths) +
            ",\"powerShellShape\":" + SafePowerShellShape(arguments, currentDirectory) +
            ",\"argv0Path\":" + JsonString(arguments.Count > 0 && SafeOwnedPath(arguments[0]) ? arguments[0] : "") +
            ",\"sha256\":" + JsonString(Sha256(commandLine)) + "}";
    }

    private static uint ParentProcessId(IntPtr process)
    {
        var size = Marshal.SizeOf(typeof(PROCESS_BASIC_INFORMATION));
        var pointer = Marshal.AllocHGlobal(size);
        try
        {
            uint returned;
            if (NtQueryInformationProcess(process, ProcessBasicInformation, pointer, (uint)size, out returned) < 0)
            {
                return 0;
            }
            var information = (PROCESS_BASIC_INFORMATION)Marshal.PtrToStructure(pointer, typeof(PROCESS_BASIC_INFORMATION));
            var parent = information.InheritedFromUniqueProcessId.ToInt64();
            return parent > 0 && parent <= uint.MaxValue ? (uint)parent : 0;
        }
        finally
        {
            Marshal.FreeHGlobal(pointer);
        }
    }

    private static string DescribeProcess(IntPtr job, uint processId)
    {
        var process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, processId);
        if (process == IntPtr.Zero)
        {
            var error = Marshal.GetLastWin32Error();
            return "{\"pid\":" + processId +
                ",\"metadataStatus\":" + JsonString(error == 87 ? "exited-before-inspection" : "inspection-failed") +
                ",\"win32Error\":" + error + "}";
        }
        try
        {
            bool inJob;
            if (!IsProcessInJob(process, job, out inJob))
            {
                return "{\"pid\":" + processId +
                    ",\"metadataStatus\":\"membership-query-failed\",\"win32Error\":" + Marshal.GetLastWin32Error() + "}";
            }
            if (!inJob)
            {
                return "{\"pid\":" + processId + ",\"metadataStatus\":\"not-in-job\"}";
            }
            // Exit is a kernel fact independent of image/command accessibility.
            // A caller may retain a handle after exit, so OpenProcess can still
            // succeed while NtQueryInformationProcess no longer has a command.
            long creationTime;
            long exitTime;
            long kernelTime;
            long userTime;
            var hasCreationTime = GetProcessTimes(process, out creationTime, out exitTime, out kernelTime, out userTime);
            if (hasCreationTime && exitTime > 0)
            {
                return "{\"pid\":" + processId +
                    ",\"metadataStatus\":\"exited\",\"startTimeTicks\":" + JsonString(creationTime.ToString()) +
                    ",\"identity\":{\"platform\":\"win32\",\"kind\":\"windows-filetime\",\"startTimeTicks\":" +
                    JsonString(creationTime.ToString()) + "}" +
                    ",\"exitProof\":{\"source\":\"GetProcessTimes\",\"exitTimeTicks\":" + JsonString(exitTime.ToString()) + "}}";
            }
            var executablePath = new StringBuilder(32768);
            uint executablePathLength = (uint)executablePath.Capacity;
            var path = QueryFullProcessImageName(process, 0, executablePath, ref executablePathLength)
                ? executablePath.ToString()
                : "";
            var commandLine = QueryProcessCommandLine(process);
            var createdAtUtc = hasCreationTime
                ? DateTime.FromFileTimeUtc(creationTime).ToString("o")
                : "";
            uint sessionId;
            var hasSessionId = ProcessIdToSessionId(processId, out sessionId);
            var parentProcessId = ParentProcessId(process);
            return "{\"pid\":" + processId +
                ",\"parentPid\":" + (parentProcessId == 0 ? "null" : parentProcessId.ToString()) +
                ",\"imageName\":" + JsonString(path.Length == 0 ? "" : Path.GetFileName(path)) +
                ",\"executablePath\":" + JsonString(path) +
                ",\"startTimeTicks\":" + JsonString(hasCreationTime ? creationTime.ToString() : "") +
                ",\"identity\":{\"platform\":\"win32\",\"kind\":\"windows-filetime\",\"startTimeTicks\":" +
                    JsonString(hasCreationTime ? creationTime.ToString() : "") + "}" +
                ",\"createdAtUtc\":" + JsonString(createdAtUtc) +
                ",\"sessionId\":" + (hasSessionId ? sessionId.ToString() : "null") +
                ",\"metadataStatus\":" + JsonString(hasCreationTime && path.Length > 0 && commandLine.Length > 0 ? "captured" : "inspection-failed") +
                ",\"commandSummary\":" + SafeCommandSummary(commandLine, ProcessCurrentDirectory(processId)) + "}";
        }
        finally
        {
            CloseHandle(process);
        }
    }

    private static List<string> DescribeProcesses(IntPtr job, List<uint> processIds)
    {
        processIds.Sort();
        var descriptions = new List<string>(processIds.Count);
        foreach (var processId in processIds)
        {
            try
            {
                descriptions.Add(DescribeProcess(job, processId));
            }
            catch
            {
                descriptions.Add("{\"pid\":" + processId + ",\"metadataStatus\":\"inspection-failed\"}");
            }
        }
        return descriptions;
    }

    // Read only explicitly requested loopback IPv4 listeners. Never inspect an
    // outside process's command. Each ancestry hop must belong to this Job.
    private static string DescribeListeners(IntPtr job, List<uint> ports, List<uint> roots)
    {
        uint size = 0;
        GetExtendedTcpTable(IntPtr.Zero, ref size, false, 2, 3, 0); // AF_INET, OWNER_PID_LISTENER
        var table = Marshal.AllocHGlobal((int)size);
        try
        {
            if (GetExtendedTcpTable(table, ref size, false, 2, 3, 0) != 0)
                throw new InvalidOperationException("Native listener ownership unavailable");
            var descriptions = new List<string>();
            var count = Marshal.ReadInt32(table);
            for (var index = 0; index < count; index++)
            {
                var row = IntPtr.Add(table, 4 + index * 24);
                var state = Marshal.ReadInt32(row);
                var address = unchecked((uint)Marshal.ReadInt32(row, 4));
                var port = (uint)((Marshal.ReadByte(row, 8) << 8) | Marshal.ReadByte(row, 9));
                if (state != 2 || !ports.Contains(port) || (address != 0 && address != 0x0100007f)) continue;
                var pid = unchecked((uint)Marshal.ReadInt32(row, 20));
                var ancestry = new List<string>();
                var visited = new HashSet<uint>();
                var current = pid;
                bool matched = false;
                while (current > 0 && visited.Add(current) && visited.Count <= 64)
                {
                    var handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, current);
                    if (handle == IntPtr.Zero) break;
                    try
                    {
                        bool member;
                        if (!IsProcessInJob(handle, job, out member) || !member) break;
                        ancestry.Add(DescribeProcess(job, current));
                        if (roots.Contains(current)) { matched = true; break; }
                        current = ParentProcessId(handle);
                    }
                    finally { CloseHandle(handle); }
                }
                // Even an outside listener is reported as a refusal, not omitted
                // and not accepted just because another owned listener exists.
                descriptions.Add("{\"port\":" + port + ",\"pid\":" + pid +
                    ",\"matchedRoot\":" + (matched ? current.ToString() : "null") +
                    ",\"ancestry\":[" + String.Join(",", ancestry.ToArray()) + "]}");
            }
            return "[" + String.Join(",", descriptions.ToArray()) + "]";
        }
        finally { Marshal.FreeHGlobal(table); }
    }

    private static bool TryReadLifecycleRequest(string request, out string[] lines)
    {
        try
        {
            lines = File.ReadAllLines(request);
            return true;
        }
        catch (IOException error)
        {
            var code = Marshal.GetHRForException(error) & 0xffff;
            if (code != 32 && code != 33) { throw; }
            Console.Error.WriteLine("[lifecycle-request] native read deferred; Win32 sharing error " + code);
            lines = null;
            return false;
        }
    }

    private sealed class HistoricalProcess
    {
        public uint Pid;
        public uint ParentPid;
        public long CreationTime;
        public long ExitTime;
        public IntPtr Handle;
        public string Description;
    }

    private static readonly List<HistoricalProcess> ProcessHistory = new List<HistoricalProcess>();
    private static bool ProcessHistoryOverflow;

    private static void UpdateProcessHistory(IntPtr job)
    {
        var active = ActiveProcessIds(job);
        var liveSet = new HashSet<uint>();
        foreach (var processId in active)
        {
            var process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, processId);
            if (process == IntPtr.Zero) continue;
            var retainedHandle = false;
            try
            {
                bool inJob;
                long creation;
                long exit;
                long kernel;
                long user;
                if (!IsProcessInJob(process, job, out inJob) || !inJob ||
                    !GetProcessTimes(process, out creation, out exit, out kernel, out user)) continue;
                var existing = ProcessHistory.Find(record => record.Pid == processId && record.CreationTime == creation);
                if (existing != null)
                {
                    if (exit > creation)
                    {
                        existing.ExitTime = exit;
                        if (existing.Handle != IntPtr.Zero)
                        {
                            CloseHandle(existing.Handle);
                            existing.Handle = IntPtr.Zero;
                        }
                    }
                    if (exit == 0) liveSet.Add(processId);
                    continue;
                }
                if (exit > 0) continue;
                liveSet.Add(processId);
                if (ProcessHistory.Count >= 16384)
                {
                    ProcessHistoryOverflow = true;
                    continue;
                }
                var description = DescribeProcess(job, processId);
                if (!description.Contains("\"metadataStatus\":\"captured\"")) continue;
                ProcessHistory.Add(new HistoricalProcess
                {
                    Pid = processId,
                    ParentPid = ParentProcessId(process),
                    CreationTime = creation,
                    ExitTime = 0,
                    Handle = process,
                    Description = description,
                });
                retainedHandle = true;
            }
            finally
            {
                if (!retainedHandle) CloseHandle(process);
            }
        }
        foreach (var historical in ProcessHistory)
        {
            if (historical.ExitTime > 0 || liveSet.Contains(historical.Pid)) continue;
            if (historical.Handle == IntPtr.Zero) continue;
            long creation;
            long exit;
            long kernel;
            long user;
            if (GetProcessTimes(historical.Handle, out creation, out exit, out kernel, out user) &&
                creation == historical.CreationTime && exit > creation)
            {
                historical.ExitTime = exit;
                CloseHandle(historical.Handle);
                historical.Handle = IntPtr.Zero;
            }
        }
    }

    private static HistoricalProcess HistoricalParentDuring(uint pid, long childCreation, out bool ambiguous)
    {
        HistoricalProcess match = null;
        ambiguous = false;
        foreach (var candidate in ProcessHistory)
        {
            if (candidate.Pid != pid ||
                candidate.CreationTime > childCreation ||
                candidate.ExitTime <= childCreation)
                continue;
            if (match != null)
            {
                ambiguous = true;
                return null;
            }
            match = candidate;
        }
        return match;
    }

    private static string HistoricalDescription(HistoricalProcess record)
    {
        if (record.ExitTime <= record.CreationTime || String.IsNullOrEmpty(record.Description)) return "";
        return record.Description.Substring(0, record.Description.Length - 1) +
            ",\"historicalRecord\":true" +
            ",\"historicalExitTimeTicks\":" + JsonString(record.ExitTime.ToString()) +
            ",\"exitProof\":{\"source\":\"GetProcessTimes\",\"exitTimeTicks\":" + JsonString(record.ExitTime.ToString()) + "}}";
    }

    private sealed class TreeSnapshot
    {
        public readonly List<uint> ProcessIds = new List<uint>();
        public readonly List<string> HistoricalDescriptions = new List<string>();
        public readonly List<string> Orphans = new List<string>();
        public bool Complete = true;
        public bool OrphansTruncated = false;
    }

    private enum HistoricalChainResult
    {
        ReachesRequestedRoot,
        ProvenUnrelated,
        Unknown,
    }

    private static void AddTreeGap(TreeSnapshot snapshot, uint pid, uint parentPid, string state, string reason, bool incomplete)
    {
        if (snapshot.Orphans.Count < 256)
        {
            snapshot.Orphans.Add(
                "{\"pid\":" + pid +
                ",\"parentPid\":" + parentPid +
                ",\"state\":" + JsonString(state) +
                ",\"reason\":" + JsonString(reason) + "}");
        }
        else
        {
            snapshot.OrphansTruncated = true;
        }
        if (incomplete) snapshot.Complete = false;
    }

    private static HistoricalChainResult HistoricalChainReachesRoot(
        IntPtr job,
        uint current,
        long childCreation,
        List<uint> roots,
        Dictionary<uint, long> activeStarts,
        out string reason,
        out List<HistoricalProcess> historicalChain)
    {
        historicalChain = new List<HistoricalProcess>();
        var visited = new HashSet<uint>();
        for (var depth = 0; current > 0 && depth < 64 && visited.Add(current); depth++)
        {
            long rootCreation;
            if (roots.Contains(current))
            {
                if (!activeStarts.TryGetValue(current, out rootCreation))
                {
                    reason = "requested-root-identity-unavailable";
                    return HistoricalChainResult.Unknown;
                }
                if (rootCreation > childCreation)
                {
                    bool ambiguous;
                    var historical = HistoricalParentDuring(current, childCreation, out ambiguous);
                    if (historical == null)
                    {
                        reason = ambiguous
                            ? "requested-root-history-ambiguous"
                            : "requested-root-exit-overlap-unavailable";
                        return HistoricalChainResult.Unknown;
                    }
                    childCreation = historical.CreationTime;
                    historicalChain.Add(historical);
                    current = historical.ParentPid;
                    continue;
                }
                reason = "historical-chain-reaches-requested-root";
                return HistoricalChainResult.ReachesRequestedRoot;
            }
            long activeCreation;
            var hasCurrentActiveIdentity = activeStarts.TryGetValue(current, out activeCreation);
            bool retainedAmbiguous = false;
            var retained = !hasCurrentActiveIdentity || activeCreation > childCreation
                ? HistoricalParentDuring(current, childCreation, out retainedAmbiguous)
                : null;
            if (retainedAmbiguous)
            {
                reason = "historical-parent-overlap-ambiguous";
                return HistoricalChainResult.Unknown;
            }
            if (retained != null)
            {
                childCreation = retained.CreationTime;
                historicalChain.Add(retained);
                current = retained.ParentPid;
                continue;
            }
            var process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, current);
            if (process == IntPtr.Zero)
            {
                bool ambiguous;
                var historical = HistoricalParentDuring(current, childCreation, out ambiguous);
                if (historical == null)
                {
                    reason = ambiguous ? "historical-parent-overlap-ambiguous" : "historical-parent-query-or-exit-overlap-unavailable";
                    return HistoricalChainResult.Unknown;
                }
                childCreation = historical.CreationTime;
                historicalChain.Add(historical);
                current = historical.ParentPid;
                continue;
            }
            try
            {
                bool inJob;
                long creation;
                long exit;
                long kernel;
                long user;
                if (!IsProcessInJob(process, job, out inJob) ||
                    !GetProcessTimes(process, out creation, out exit, out kernel, out user))
                {
                    reason = "historical-parent-membership-or-identity-query-failed";
                    return HistoricalChainResult.Unknown;
                }
                if (exit > 0)
                {
                    if (creation > childCreation || childCreation >= exit)
                    {
                        reason = "historical-parent-exit-does-not-overlap-child-creation";
                        return HistoricalChainResult.Unknown;
                    }
                    var historical = ProcessHistory.Find(
                        candidate => candidate.Pid == current && candidate.CreationTime == creation);
                    if (historical == null)
                    {
                        reason = "historical-parent-description-unavailable";
                        return HistoricalChainResult.Unknown;
                    }
                    historical.ExitTime = exit;
                    historicalChain.Add(historical);
                    childCreation = creation;
                    current = historical.ParentPid;
                    continue;
                }
                if (creation > childCreation)
                {
                    bool ambiguous;
                    var historical = HistoricalParentDuring(current, childCreation, out ambiguous);
                    if (historical == null)
                    {
                        reason = ambiguous ? "historical-parent-overlap-ambiguous" : "historical-parent-pid-reuse-ambiguous";
                        return HistoricalChainResult.Unknown;
                    }
                    childCreation = historical.CreationTime;
                    historicalChain.Add(historical);
                    current = historical.ParentPid;
                    continue;
                }
                if (!inJob)
                {
                    reason = "positive-unrelated-outside-job-chain";
                    return HistoricalChainResult.ProvenUnrelated;
                }
                childCreation = creation;
                current = ParentProcessId(process);
            }
            finally
            {
                CloseHandle(process);
            }
        }
        if (current == 0)
        {
            reason = "positive-unrelated-zero-root-chain";
            return HistoricalChainResult.ProvenUnrelated;
        }
        reason = "historical-chain-cycle-or-depth-exceeded";
        return HistoricalChainResult.Unknown;
    }

    private static TreeSnapshot DescendantProcessIds(IntPtr job, List<uint> roots)
    {
        var snapshot = new TreeSnapshot();
        if (ProcessHistoryOverflow) snapshot.Complete = false;
        var active = ActiveProcessIds(job);
        var activeSet = new HashSet<uint>(active);
        var parents = new Dictionary<uint, uint>();
        var starts = new Dictionary<uint, long>();
        foreach (var processId in active)
        {
            var process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, processId);
            if (process == IntPtr.Zero)
            {
                if (Marshal.GetLastWin32Error() != 87) snapshot.Complete = false;
                continue;
            }
            try
            {
                bool inJob;
                long creationTime;
                long exitTime;
                long kernelTime;
                long userTime;
                if (!IsProcessInJob(process, job, out inJob) || !inJob ||
                    !GetProcessTimes(process, out creationTime, out exitTime, out kernelTime, out userTime))
                {
                    snapshot.Complete = false;
                    continue;
                }
                if (exitTime > 0) continue;
                parents[processId] = ParentProcessId(process);
                starts[processId] = creationTime;
            }
            finally
            {
                CloseHandle(process);
            }
        }
        foreach (var root in roots)
        {
            if (!parents.ContainsKey(root) || !starts.ContainsKey(root)) snapshot.Complete = false;
        }
        foreach (var processId in active)
        {
            var current = processId;
            var visited = new HashSet<uint>();
            var chain = new List<uint>();
            var matched = false;
            while (current > 0)
            {
                if (visited.Count >= 64)
                {
                    AddTreeGap(snapshot, processId, current, "unknown", "ancestry-depth-exceeded", true);
                    break;
                }
                if (!visited.Add(current))
                {
                    AddTreeGap(snapshot, processId, current, "unknown", "ancestry-cycle", true);
                    break;
                }
                chain.Add(current);
                if (roots.Contains(current))
                {
                    matched = true;
                    break;
                }
                uint parent;
                if (!parents.TryGetValue(current, out parent))
                {
                    AddTreeGap(snapshot, processId, current, "unknown", "active-chain-record-unavailable", true);
                    break;
                }
                if (activeSet.Contains(parent) && starts.ContainsKey(parent) && starts.ContainsKey(current) &&
                    starts[parent] > starts[current])
                {
                    string reason;
                    List<HistoricalProcess> historicalChain;
                    var result = HistoricalChainReachesRoot(job, parent, starts[current], roots, starts, out reason, out historicalChain);
                    if (result == HistoricalChainResult.ReachesRequestedRoot)
                    {
                        matched = true;
                        foreach (var historical in historicalChain)
                        {
                            var description = HistoricalDescription(historical);
                            if (String.IsNullOrEmpty(description))
                            {
                                snapshot.Complete = false;
                                continue;
                            }
                            if (!snapshot.HistoricalDescriptions.Contains(description))
                                snapshot.HistoricalDescriptions.Add(description);
                        }
                    }
                    AddTreeGap(
                        snapshot,
                        processId,
                        parent,
                        result == HistoricalChainResult.ProvenUnrelated
                            ? "unrelated"
                            : result == HistoricalChainResult.ReachesRequestedRoot ? "historical-requested-subtree" : "unknown",
                        reason,
                        result == HistoricalChainResult.Unknown);
                    break;
                }
                if (!activeSet.Contains(parent) && !roots.Contains(parent))
                {
                    if (parent == 0)
                    {
                        AddTreeGap(snapshot, processId, parent, "unrelated", "positive-outside-job-root", false);
                        break;
                    }
                    string reason;
                    List<HistoricalProcess> historicalChain;
                    var result = HistoricalChainReachesRoot(job, parent, starts[current], roots, starts, out reason, out historicalChain);
                    if (result == HistoricalChainResult.ReachesRequestedRoot)
                    {
                        matched = true;
                        foreach (var historical in historicalChain)
                        {
                            var description = HistoricalDescription(historical);
                            if (String.IsNullOrEmpty(description))
                            {
                                snapshot.Complete = false;
                                continue;
                            }
                            if (!snapshot.HistoricalDescriptions.Contains(description))
                                snapshot.HistoricalDescriptions.Add(description);
                        }
                    }
                    AddTreeGap(
                        snapshot,
                        processId,
                        parent,
                        result == HistoricalChainResult.ProvenUnrelated
                            ? "unrelated"
                            : result == HistoricalChainResult.ReachesRequestedRoot ? "historical-requested-subtree" : "unknown",
                        reason,
                        result == HistoricalChainResult.Unknown);
                    break;
                }
                current = parent;
            }
            if (matched)
            {
                foreach (var member in chain)
                {
                    if (snapshot.ProcessIds.Contains(member)) continue;
                    if (snapshot.ProcessIds.Count >= 1024)
                    {
                        snapshot.Complete = false;
                        break;
                    }
                    snapshot.ProcessIds.Add(member);
                }
            }
        }
        return snapshot;
    }

    // Test-only read-only observer. Admission remains the actual retained Job,
    // never a machine-wide process query or a name-based process operation.
    private static void ObserveLifecycleRequests(IntPtr job, string directory)
    {
        if (String.IsNullOrEmpty(directory))
        {
            return;
        }
        UpdateProcessHistory(job);
        foreach (var request in Directory.GetFiles(directory, "*.request"))
        {
            string[] lines;
            // Retry only a locked request on the next existing poll; the caller's
            // original deadline and all ownership validation remain unchanged.
            if (!TryReadLifecycleRequest(request, out lines)) { continue; }
            var ids = new List<uint>();
            var ports = new List<uint>();
            var treeRoots = new List<uint>();
            foreach (var line in lines)
            {
                if (line.StartsWith("port:", StringComparison.Ordinal))
                {
                    uint port;
                    if (!uint.TryParse(line.Substring(5), out port) || port == 0 || port > 65535 || ports.Count >= 64)
                        throw new InvalidOperationException("Invalid scoped listener observation request");
                    ports.Add(port);
                    continue;
                }
                if (line.StartsWith("tree:", StringComparison.Ordinal))
                {
                    uint treeRoot;
                    if (!uint.TryParse(line.Substring(5), out treeRoot) || treeRoot == 0 || treeRoots.Count >= 16)
                        throw new InvalidOperationException("Invalid scoped lifecycle tree request");
                    treeRoots.Add(treeRoot);
                    continue;
                }
                uint pid;
                if (!uint.TryParse(line, out pid) || pid == 0 || ids.Count >= 64)
                {
                    throw new InvalidOperationException("Invalid scoped lifecycle observation request");
                }
                ids.Add(pid);
            }
            var treeSnapshot = DescendantProcessIds(job, treeRoots);
            foreach (var processId in treeSnapshot.ProcessIds)
            {
                if (!ids.Contains(processId))
                {
                    ids.Add(processId);
                }
            }
            var descriptions = DescribeProcesses(job, ids);
            descriptions.AddRange(treeSnapshot.HistoricalDescriptions);
            if (treeRoots.Count > 0 && descriptions.Exists(description => !description.Contains("\"metadataStatus\":\"captured\"")))
            {
                treeSnapshot.Complete = false;
            }
            var listeners = ports.Count == 0 ? "" :
                ",\"requestedPorts\":[" + String.Join(",", ports.ConvertAll(p => p.ToString()).ToArray()) +
                "],\"listeners\":" + DescribeListeners(job, ports, ids);
            var trees = treeRoots.Count == 0 ? "" :
                ",\"requestedTrees\":[" + String.Join(",", treeRoots.ConvertAll(p => p.ToString()).ToArray()) +
                "],\"treeOwnershipComplete\":" + (treeSnapshot.Complete ? "true" : "false") +
                ",\"treeCompleteness\":" + JsonString(treeSnapshot.Complete ? "complete" : "unknown") +
                ",\"treeOrphans\":[" + String.Join(",", treeSnapshot.Orphans.ToArray()) + "]" +
                ",\"treeOrphansTruncated\":" + (treeSnapshot.OrphansTruncated ? "true" : "false");
            var response = request + ".response";
            File.WriteAllText(response + ".tmp",
                "{\"observedAtUtc\":" + JsonString(DateTime.UtcNow.ToString("o")) +
                ",\"processes\":[" + String.Join(",", descriptions.ToArray()) + "]" + listeners + trees + "}");
            File.Move(response + ".tmp", response);
            File.Delete(request);
        }
    }

    private static void WriteReceipt(
        string path,
        uint rootPid,
        uint rootExitCode,
        uint activeProcesses,
        List<string> activeProcessDescriptions,
        bool activeProcessDescriptionsTruncated,
        string metadataCapturedAtUtc,
        bool forcedTerminationAttempted,
        bool forcedTerminationSucceeded,
        int forcedTerminationError,
        uint postTerminationActiveProcesses)
    {
        var empty = activeProcesses == 0 ? "true" : "false";
        var processDescriptions = new StringBuilder("[");
        for (var index = 0; index < activeProcessDescriptions.Count; index++)
        {
            if (index > 0)
            {
                processDescriptions.Append(',');
            }
            processDescriptions.Append(activeProcessDescriptions[index]);
        }
        processDescriptions.Append(']');
        var content =
            "{\"schemaVersion\":1,\"mechanism\":\"windows-job-object\",\"containmentEstablished\":true," +
            "\"rootPid\":" + rootPid + ",\"rootExitCode\":" + rootExitCode + ",\"rootSignal\":null," +
            "\"containmentEmpty\":" + empty + ",\"retainedOriginalIdentitiesVerified\":" + empty + "," +
            "\"escapedDescendants\":[],\"activeContainedProcessCount\":" + activeProcesses + "," +
            "\"activeContainedProcesses\":" + processDescriptions + "," +
            "\"activeContainedProcessesTruncated\":" + (activeProcessDescriptionsTruncated ? "true" : "false") + "," +
            "\"metadataCapturedAtUtc\":" + JsonString(metadataCapturedAtUtc) + "," +
            "\"forcedTerminationAttempted\":" + (forcedTerminationAttempted ? "true" : "false") + "," +
            "\"forcedTerminationSucceeded\":" + (forcedTerminationSucceeded ? "true" : "false") + "," +
            "\"forcedTerminationError\":" + forcedTerminationError + "," +
            "\"postTerminationActiveProcessCount\":" + postTerminationActiveProcesses + "}\n";
        var temporaryPath = path + ".tmp." + System.Diagnostics.Process.GetCurrentProcess().Id;
        File.WriteAllText(temporaryPath, content);
        if (File.Exists(path))
        {
            File.Delete(path);
        }
        File.Move(temporaryPath, path);
    }

    public static int Main(string[] args)
    {
        if (args.Length < 2)
        {
            return 126;
        }
        var receiptPath = args[0];
        var executable = args[1];
        var commandLine = new StringBuilder(Quote(executable));
        for (var index = 2; index < args.Length; index++)
        {
            commandLine.Append(' ').Append(Quote(args[index]));
        }

        var job = CreateJobObject(IntPtr.Zero, null);
        if (job == IntPtr.Zero)
        {
            return 126;
        }
        var process = new PROCESS_INFORMATION();
        try
        {
            var limits = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
            limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            var limitsSize = Marshal.SizeOf(typeof(JOBOBJECT_EXTENDED_LIMIT_INFORMATION));
            var limitsPointer = Marshal.AllocHGlobal(limitsSize);
            try
            {
                Marshal.StructureToPtr(limits, limitsPointer, false);
                if (!SetInformationJobObject(job, JobObjectExtendedLimitInformation, limitsPointer, (uint)limitsSize))
                {
                    return 126;
                }
            }
            finally
            {
                Marshal.FreeHGlobal(limitsPointer);
            }

            var processAttributes = new SECURITY_ATTRIBUTES { nLength = Marshal.SizeOf(typeof(SECURITY_ATTRIBUTES)) };
            var threadAttributes = new SECURITY_ATTRIBUTES { nLength = Marshal.SizeOf(typeof(SECURITY_ATTRIBUTES)) };
            var startup = new STARTUPINFO
            {
                cb = Marshal.SizeOf(typeof(STARTUPINFO)),
                dwFlags = STARTF_USESTDHANDLES,
                hStdInput = GetStdHandle(-10),
                hStdOutput = GetStdHandle(-11),
                hStdError = GetStdHandle(-12),
            };
            if (!CreateProcess(
                executable,
                commandLine.ToString(),
                ref processAttributes,
                ref threadAttributes,
                true,
                CREATE_SUSPENDED,
                IntPtr.Zero,
                null,
                ref startup,
                out process))
            {
                return 126;
            }
            if (!AssignProcessToJobObject(job, process.hProcess))
            {
                TerminateProcess(process.hProcess, 126);
                WaitForSingleObject(process.hProcess, INFINITE);
                return 126;
            }
            var lifecycleDirectory = Environment.GetEnvironmentVariable("LA_E2E_LIFECYCLE_DIR");
            if (!String.IsNullOrEmpty(lifecycleDirectory))
            {
                File.WriteAllText(Path.Combine(lifecycleDirectory, "binding.json"),
                    "{\"rootPid\":" + process.dwProcessId + ",\"invocation\":" +
                    JsonString(Environment.GetEnvironmentVariable("LA_E2E_LIFECYCLE_INVOCATION")) + "}");
            }
            if (ResumeThread(process.hThread) == 0xffffffff)
            {
                return 126;
            }
            while (WaitForSingleObject(process.hProcess, 100) == WAIT_TIMEOUT)
            {
                ObserveLifecycleRequests(job, lifecycleDirectory);
            }
            uint rootExitCode;
            if (!GetExitCodeProcess(process.hProcess, out rootExitCode))
            {
                return 126;
            }

            uint active = ActiveProcesses(job);
            for (var attempt = 0; attempt < 50 && active > 0; attempt++)
            {
                Thread.Sleep(100);
                active = ActiveProcesses(job);
            }
            var activeProcessIds = new List<uint>();
            var activeProcessDescriptionsTruncated = false;
            if (active > 0)
            {
                try
                {
                    activeProcessIds = ActiveProcessIds(job);
                    if (activeProcessIds.Count > 32)
                    {
                        activeProcessIds = activeProcessIds.GetRange(0, 32);
                        activeProcessDescriptionsTruncated = true;
                    }
                }
                catch
                {
                    activeProcessDescriptionsTruncated = true;
                }
            }
            var activeProcessDescriptions = DescribeProcesses(job, activeProcessIds);
            // Retain the observation boundary before TerminateJobObject can hide
            // a product survivor. WriteReceipt runs after recovery.
            var metadataCapturedAtUtc = DateTime.UtcNow.ToString("o");
            var forcedTerminationAttempted = active > 0;
            var forcedTerminationSucceeded = false;
            var forcedTerminationError = 0;
            var postTerminationActiveProcesses = active;
            if (active > 0)
            {
                forcedTerminationSucceeded = TerminateJobObject(job, 125);
                if (!forcedTerminationSucceeded)
                {
                    forcedTerminationError = Marshal.GetLastWin32Error();
                }
                for (var attempt = 0; attempt < 20 && postTerminationActiveProcesses > 0; attempt++)
                {
                    Thread.Sleep(100);
                    postTerminationActiveProcesses = ActiveProcesses(job);
                }
            }
            WriteReceipt(
                receiptPath,
                process.dwProcessId,
                rootExitCode,
                active,
                activeProcessDescriptions,
                activeProcessDescriptionsTruncated,
                metadataCapturedAtUtc,
                forcedTerminationAttempted,
                forcedTerminationSucceeded,
                forcedTerminationError,
                postTerminationActiveProcesses);
            if (active > 0)
            {
                return 125;
            }
            return unchecked((int)rootExitCode);
        }
        finally
        {
            if (process.hThread != IntPtr.Zero) CloseHandle(process.hThread);
            if (process.hProcess != IntPtr.Zero) CloseHandle(process.hProcess);
            CloseHandle(job);
        }
    }
}
