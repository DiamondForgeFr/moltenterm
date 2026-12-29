// Copyright 2026, Command Line Inc.
// SPDX-License-Identifier: Apache-2.0

import { SettingsKeyAtomFnType, WaveEnv, WaveEnvSubset } from "@/app/waveenv/waveenv";

export type PreviewEnv = WaveEnvSubset<{
    electron: {
        onQuicklook: WaveEnv["electron"]["onQuicklook"];
        copyFileToClipboard: WaveEnv["electron"]["copyFileToClipboard"]; // MOLTENTERM-PATCH (#2115)
        trashItem: WaveEnv["electron"]["trashItem"]; // MOLTENTERM-PATCH (#2899)
        copyFilesToClipboard: WaveEnv["electron"]["copyFilesToClipboard"]; // MOLTENTERM-PATCH (#2899)
        readClipboardFiles: WaveEnv["electron"]["readClipboardFiles"]; // MOLTENTERM-PATCH (#2899)
    };
    rpc: {
        ConnEnsureCommand: WaveEnv["rpc"]["ConnEnsureCommand"];
        FileInfoCommand: WaveEnv["rpc"]["FileInfoCommand"];
        FileReadCommand: WaveEnv["rpc"]["FileReadCommand"];
        FileListStreamCommand: WaveEnv["rpc"]["FileListStreamCommand"];
        FileWriteCommand: WaveEnv["rpc"]["FileWriteCommand"];
        FileMoveCommand: WaveEnv["rpc"]["FileMoveCommand"];
        FileDeleteCommand: WaveEnv["rpc"]["FileDeleteCommand"];
        FileTransferCheckCommand: WaveEnv["rpc"]["FileTransferCheckCommand"]; // MOLTENTERM-PATCH (#2899)
        FileTransferCommand: WaveEnv["rpc"]["FileTransferCommand"]; // MOLTENTERM-PATCH (#2899)
        FileTransferCancelCommand: WaveEnv["rpc"]["FileTransferCancelCommand"]; // MOLTENTERM-PATCH (#2899)
        SetConfigCommand: WaveEnv["rpc"]["SetConfigCommand"];
        SetMetaCommand: WaveEnv["rpc"]["SetMetaCommand"];
        FetchSuggestionsCommand: WaveEnv["rpc"]["FetchSuggestionsCommand"];
        DisposeSuggestionsCommand: WaveEnv["rpc"]["DisposeSuggestionsCommand"];
        FileCopyCommand: WaveEnv["rpc"]["FileCopyCommand"];
        FileCreateCommand: WaveEnv["rpc"]["FileCreateCommand"];
        FileMkdirCommand: WaveEnv["rpc"]["FileMkdirCommand"];
    };
    atoms: {
        fullConfigAtom: WaveEnv["atoms"]["fullConfigAtom"];
        workspace: WaveEnv["atoms"]["workspace"]; // MOLTENTERM-PATCH (#1624): its project confines the panel
    };
    services: {
        object: WaveEnv["services"]["object"];
    };
    wos: WaveEnv["wos"];
    getSettingsKeyAtom: SettingsKeyAtomFnType<"preview:showhiddenfiles" | "editor:fontsize" | "preview:defaultsort">;
    getConnStatusAtom: WaveEnv["getConnStatusAtom"];
}>;
