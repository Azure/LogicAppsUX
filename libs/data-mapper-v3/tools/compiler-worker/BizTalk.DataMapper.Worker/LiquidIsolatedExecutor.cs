using System.Diagnostics;
using System.Text;
using System.Text.Json;
using BizTalk.DataMapper.Core;

namespace BizTalk.DataMapper.Worker;

internal static class LiquidIsolatedExecutor
{
    private static readonly TimeSpan Timeout = TimeSpan.FromSeconds(15);

    public static async Task<LiquidTestMapResult> ExecuteAsync(LiquidTestMapRequest request, JsonSerializerOptions options)
    {
        LiquidTestMapResult? limitFailure = LiquidTestMapService.CheckRequest(request);
        if (limitFailure is not null)
        {
            return limitFailure;
        }

        string? executable = Environment.ProcessPath;
        if (string.IsNullOrEmpty(executable))
        {
            return LiquidTestMapResult.Failure("Cannot locate the Liquid worker executable.");
        }
        var startInfo = new ProcessStartInfo
        {
            FileName = executable,
            UseShellExecute = false,
            RedirectStandardInput = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            StandardInputEncoding = new UTF8Encoding(false),
            StandardOutputEncoding = Encoding.UTF8,
            StandardErrorEncoding = Encoding.UTF8,
            CreateNoWindow = true
        };
        if (string.Equals(Path.GetFileNameWithoutExtension(executable), "dotnet", StringComparison.OrdinalIgnoreCase))
        {
            startInfo.ArgumentList.Add(typeof(Program).Assembly.Location);
        }
        startInfo.ArgumentList.Add("--liquid-execute");

        try
        {
            using var process = Process.Start(startInfo);
            if (process is null)
            {
                return LiquidTestMapResult.Failure("Could not start the isolated Liquid worker.");
            }
            using var cancellation = new CancellationTokenSource(Timeout);
            try
            {
                Task<string> outputTask = process.StandardOutput.ReadToEndAsync(cancellation.Token);
                Task errorTask = process.StandardError.BaseStream.CopyToAsync(Stream.Null, cancellation.Token);
                string payload = JsonSerializer.Serialize(request, options);
                await process.StandardInput.WriteLineAsync(payload.AsMemory(), cancellation.Token);
                await process.StandardInput.FlushAsync(cancellation.Token);
                process.StandardInput.Close();
                await process.WaitForExitAsync(cancellation.Token);
                string output = await outputTask;
                await errorTask;
                if (process.ExitCode == Program.LiquidTimeoutExitCode)
                {
                    return LiquidTestMapResult.Failure("Liquid Test Map exceeded the isolated worker time limit.");
                }
                if (process.ExitCode != 0)
                {
                    return LiquidTestMapResult.Failure(
                        $"The isolated Liquid worker exited unexpectedly (code {process.ExitCode}). " +
                        "Check for unbounded recursive schema references or overly complex input and templates.");
                }
                return JsonSerializer.Deserialize<LiquidTestMapResult>(output, options)
                    ?? LiquidTestMapResult.Failure("The isolated Liquid worker returned an empty response.");
            }
            catch (OperationCanceledException) when (cancellation.IsCancellationRequested)
            {
                StopProcess(process);
                return LiquidTestMapResult.Failure($"Liquid Test Map exceeded the {Timeout.TotalSeconds:0}-second time limit.");
            }
            catch (Exception exception) when (exception is IOException or InvalidOperationException or JsonException or System.ComponentModel.Win32Exception)
            {
                StopProcess(process);
                return LiquidTestMapResult.Failure($"The isolated Liquid worker failed ({exception.GetType().Name}).");
            }
        }
        catch (Exception exception) when (exception is IOException or InvalidOperationException or JsonException or System.ComponentModel.Win32Exception)
        {
            return LiquidTestMapResult.Failure($"The isolated Liquid worker failed ({exception.GetType().Name}).");
        }
    }

    private static void StopProcess(Process process)
    {
        try
        {
            if (!process.HasExited)
            {
                process.Kill(entireProcessTree: true);
                process.WaitForExit(2_000);
            }
        }
        catch (InvalidOperationException)
        {
        }
        catch (System.ComponentModel.Win32Exception)
        {
        }
    }
}
