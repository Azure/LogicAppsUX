using LogicAppsLanguageServer.Handlers;
using LogicAppsLanguageServer.Handlers.CompletionHandler;
using LogicAppsLanguageServer.Handlers.HoverHandler;

namespace LogicAppsLanguageServer.Tests;

public class HandlerRegistrationOptionsTests
{
    [Fact]
    public void DocumentHandlers_DeferDocumentSelectionToLanguageClient()
    {
        Assert.Null(TextDocumentSyncHandler.DocumentSelector);
        Assert.Null(HoverHandler.DocumentSelector);
        Assert.Null(CompletionHandler.DocumentSelector);
        Assert.Null(CodeLensHandler.DocumentSelector);
    }
}
