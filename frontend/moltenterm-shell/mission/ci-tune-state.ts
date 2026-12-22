// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The tune's reading (#2983, FR-MC-052): what the Tune block of the CI/CD panel and the companion's Resources block both show
// of wavesrv's one answer. It reads when it is mounted and when what the proposals rest on moves (stamp), and again when the
// developer asks; it has no timer of its own.

import { fireAndForget } from "@/util/util";
import { useCallback, useEffect, useRef, useState } from "react";
import { serverErrorText } from "../i18n/server-text";
import { ciTune } from "./ci-tune-client";
import type { TuneResult } from "./ci-tune-model";

export type CiTuneState = {
    result: TuneResult;
    error: string;
    reading: boolean;
    // Reads again (refresh: asks GitHub again too, once its shortest gap has passed).
    read: (refresh: boolean) => void;
    // Takes the answer an apply, an answer or an undo gave back as the new reading.
    set: (result: TuneResult) => void;
};

// given: a reading handed in instead of asked (the preview and the tests): it is shown as it is and nothing is read.
export function useCiTune(dir: string, stamp: string, given?: TuneResult): CiTuneState {
    const [result, setResult] = useState<TuneResult>(null);
    const [error, setError] = useState<string>(null);
    const [reading, setReading] = useState(false);
    const load = useRef<(refresh: boolean) => void>(() => {});
    useEffect(() => {
        setResult(null);
        setError(null);
    }, [dir]);
    useEffect(() => {
        if (!dir || given != null) {
            return;
        }
        let active = true;
        let sequence = 0;
        load.current = (refresh) => {
            const mine = ++sequence;
            setReading(true);
            fireAndForget(async () => {
                try {
                    const next = await ciTune(dir, refresh);
                    if (active && mine === sequence && next?.dir === dir) {
                        setResult(next);
                        setError(null);
                    }
                } catch (e) {
                    if (active && mine === sequence) {
                        setError(serverErrorText(e));
                    }
                } finally {
                    if (active && mine === sequence) {
                        setReading(false);
                    }
                }
            });
        };
        load.current(false);
        return () => {
            active = false;
            load.current = () => {};
        };
    }, [dir, stamp, given]);
    const read = useCallback((refresh: boolean) => load.current(refresh), []);
    const set = useCallback((next: TuneResult) => setResult(next), []);
    const shown = given ?? result;
    return { result: shown?.dir === dir ? shown : null, error, reading, read, set };
}
