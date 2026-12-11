"""Reviewed whole-build compatibility decisions; literal data only."""

COMPATIBILITY_RECEIPTS = {'version': 1,
 'owners': ('recording_workspace.py',
            'disco/metadata/projection_cache.py',
            'disco/metadata/metadata_objects.py',
            'workspace_service.py'),
 'reviews': ({'id': 'complete-h5-attribute-inventory-2026-11-20',
              'decision': 'breaking',
              'reviewed_build': ('bad39ada477961753507359f07d09fe767169841dcb22af0dd61df91567a972f',
                                 'a49da9dbddefd6fb8d617e13e4956bcf07a9110c8bbf8f9d82207f3281942ae9',
                                 '8cb62575cf0fc6198a7e2d4d51e20d7ff14ad6172200bc917d13b3b2b9a372cd',
                                 '9b75c0fa9610e90a9d97304d20e7c7864663248bcc2ee3ac6fa67586a15f94c1',
                                 '04faa42a70bbd6f63044df7b1e67640b4a0f49b919b8f8c86294557f5a2ba024'),
              'legacy_owners': None,
              'legacy_contract': None,
              'rationale': 'Older projections lack a verified inventory of the original physical H5 '
                           'attributes. Rebuild each affected recording and validate search coverage '
                           'before publication, preserving acquisition records and epoch fingerprints.',
              'evidence': ('python/tests/test_workspace_h5_attributes.py',
                           'python/disco/metadata/tests/test_h5_attribute_search.py',
                           'python/tests/test_workspace_refresh_cache.py',
                           'docs/dev/METADATA_REFRESH.md')},
             {'id': 'stimulus-device-metadata-2026-11-20',
              'decision': 'breaking',
              'reviewed_build': ('db75dad625b0b03c9ea54efdff3152e38f14fb068250658caf4a2b84d3276c3e',
                                 'a49da9dbddefd6fb8d617e13e4956bcf07a9110c8bbf8f9d82207f3281942ae9',
                                 '8cb62575cf0fc6198a7e2d4d51e20d7ff14ad6172200bc917d13b3b2b9a372cd',
                                 '2d6b061869a5f1f3eb21bef264c31c9cb30ef59c8fff57587df1e194de006f50',
                                 '04faa42a70bbd6f63044df7b1e67640b4a0f49b919b8f8c86294557f5a2ba024'),
              'legacy_owners': None,
              'legacy_contract': None,
              'rationale': 'Source projections now read device-scoped stimulus settings from the verified '
                           'H5. Earlier projections omit these values and must be rebuilt. Legacy '
                           'acquisition documents and epoch fingerprints are preserved.',
              'evidence': ('python/tests/test_workspace_source_identity.py',
                           'docs/dev/RECORDING_WORKSPACE_IMPORT.md')},
             {'id': 'release-0.1.12-projection-compatibility-2026-10-14',
              'decision': 'compatible',
              'reviewed_build': ('6f8a583c021153c373ddc90e5f68aef1be8d690ed2882cbfb43eb814cb240230',
                                 'a49da9dbddefd6fb8d617e13e4956bcf07a9110c8bbf8f9d82207f3281942ae9',
                                 '8cb62575cf0fc6198a7e2d4d51e20d7ff14ad6172200bc917d13b3b2b9a372cd',
                                 'c7e3038863a63144ca2faaa3a2ed5733916759f58570df86c340ef554b1c96db',
                                 '04faa42a70bbd6f63044df7b1e67640b4a0f49b919b8f8c86294557f5a2ba024'),
              'legacy_owners': ('7dbf2d4d17fb0f06f084b0fd74a9e2376899afe07cba8257eb3c8fd803e55139',
                                'a49da9dbddefd6fb8d617e13e4956bcf07a9110c8bbf8f9d82207f3281942ae9',
                                '8cb62575cf0fc6198a7e2d4d51e20d7ff14ad6172200bc917d13b3b2b9a372cd',
                                '1f7da71b300a2c617cc6f67cf70a2790d609f3d115828e1b092a518003178be8'),
              'legacy_contract': 'd612c67e1297f3f64eb96339150a9b9a007d55003e8c5d38f21a8aa695d55f37',
              'rationale': 'Relative to add33d153ae8f533d5c4a68c50690764323c4336, recording_workspace only '
                           'adds recording_location during NEW import CLI handling. Existing-project '
                           'projection construction, codecs and verification are unchanged. WorkspaceService '
                           'only delegates its contract selection to this exact reviewed resolver. Native '
                           'index, typed index and scientific-input witnesses remain unchanged.',
              'evidence': ('git:add33d153ae8f533d5c4a68c50690764323c4336',
                           'docs/dev/project-version-first-open-2026-10-14.md',
                           'python/tests/test_workspace_projection_contract.py',
                           'python/tests/test_workspace_refresh_cache.py')},
             {'id': 'cell-identity-presentation-compatibility-2026-10-14',
              'decision': 'compatible',
              'reviewed_build': ('6f8a583c021153c373ddc90e5f68aef1be8d690ed2882cbfb43eb814cb240230',
                                 'a49da9dbddefd6fb8d617e13e4956bcf07a9110c8bbf8f9d82207f3281942ae9',
                                 '8cb62575cf0fc6198a7e2d4d51e20d7ff14ad6172200bc917d13b3b2b9a372cd',
                                 '28fea6b5d8fe45378159f7c6888346990c750e3a72f0b900c28af0474e211f4f',
                                 '04faa42a70bbd6f63044df7b1e67640b4a0f49b919b8f8c86294557f5a2ba024'),
              'legacy_owners': ('7dbf2d4d17fb0f06f084b0fd74a9e2376899afe07cba8257eb3c8fd803e55139',
                                'a49da9dbddefd6fb8d617e13e4956bcf07a9110c8bbf8f9d82207f3281942ae9',
                                '8cb62575cf0fc6198a7e2d4d51e20d7ff14ad6172200bc917d13b3b2b9a372cd',
                                '1f7da71b300a2c617cc6f67cf70a2790d609f3d115828e1b092a518003178be8'),
              'legacy_contract': 'd612c67e1297f3f64eb96339150a9b9a007d55003e8c5d38f21a8aa695d55f37',
              'rationale': 'Relative to 6b81372, workspace_service only adds recorded cell_type to '
                           'cell-level tree presentation inside the existing row loop. Projection '
                           'construction, codecs, scientific input checks and all other vector owners are '
                           'unchanged. Independently reviewed as additive display metadata; no reads, '
                           'membership or authority changes.',
              'evidence': ('git:6b81372',
                           'docs/dev/cell-identity-placement-2026-10-14.md',
                           'python/tests/test_workspace_projection_contract.py',
                           'python/tests/test_workspace_tree_pages.py',
                           'python/tests/test_workspace_refresh_cache.py')},
             {'id': 'dedicated-project-heap-compatibility-2026-10-14',
              'decision': 'compatible',
              'reviewed_build': ('6f8a583c021153c373ddc90e5f68aef1be8d690ed2882cbfb43eb814cb240230',
                                 'a49da9dbddefd6fb8d617e13e4956bcf07a9110c8bbf8f9d82207f3281942ae9',
                                 '8cb62575cf0fc6198a7e2d4d51e20d7ff14ad6172200bc917d13b3b2b9a372cd',
                                 '5ff4111053048cf5e3907fa3dc58184e9f9b76c3632c79198ea603dfaee40017',
                                 '04faa42a70bbd6f63044df7b1e67640b4a0f49b919b8f8c86294557f5a2ba024'),
              'legacy_owners': ('7dbf2d4d17fb0f06f084b0fd74a9e2376899afe07cba8257eb3c8fd803e55139',
                                'a49da9dbddefd6fb8d617e13e4956bcf07a9110c8bbf8f9d82207f3281942ae9',
                                '8cb62575cf0fc6198a7e2d4d51e20d7ff14ad6172200bc917d13b3b2b9a372cd',
                                '1f7da71b300a2c617cc6f67cf70a2790d609f3d115828e1b092a518003178be8'),
              'legacy_contract': 'd612c67e1297f3f64eb96339150a9b9a007d55003e8c5d38f21a8aa695d55f37',
              'rationale': 'Relative to b82de83, WorkspaceService only wraps refresh in the explicitly '
                           'installed dedicated-process heap lifetime. Removing that wrapper and its '
                           'contextlib import produces an identical whole-file AST. Projection construction, '
                           'codecs, source verification, recorded values and all other vector owners are '
                           'unchanged. Collector state grants no scientific authority.',
              'evidence': ('git:b82de83c3ea388e326288e3356770edc9518616f',
                           'docs/dev/process-heap-performance-2026-10-14.md',
                           'python/tests/test_workspace_process_heap.py',
                           'python/tests/test_workspace_projection_contract.py',
                           'python/tests/test_workspace_refresh_cache.py')},
             {'id': 'whole-trace-batch-compatibility-2026-10-14',
              'decision': 'compatible',
              'reviewed_build': ('6f8a583c021153c373ddc90e5f68aef1be8d690ed2882cbfb43eb814cb240230',
                                 'a49da9dbddefd6fb8d617e13e4956bcf07a9110c8bbf8f9d82207f3281942ae9',
                                 '8cb62575cf0fc6198a7e2d4d51e20d7ff14ad6172200bc917d13b3b2b9a372cd',
                                 '86606d41763c9b745cf303c50efbed3b13d3e7255ac6e9667d24fd7237a5420b',
                                 '04faa42a70bbd6f63044df7b1e67640b4a0f49b919b8f8c86294557f5a2ba024'),
              'legacy_owners': ('7dbf2d4d17fb0f06f084b0fd74a9e2376899afe07cba8257eb3c8fd803e55139',
                                'a49da9dbddefd6fb8d617e13e4956bcf07a9110c8bbf8f9d82207f3281942ae9',
                                '8cb62575cf0fc6198a7e2d4d51e20d7ff14ad6172200bc917d13b3b2b9a372cd',
                                '1f7da71b300a2c617cc6f67cf70a2790d609f3d115828e1b092a518003178be8'),
              'legacy_contract': 'd612c67e1297f3f64eb96339150a9b9a007d55003e8c5d38f21a8aa695d55f37',
              'rationale': 'Relative to installed source82d541e, removing only the new trace_batch method '
                           'and its canonical trace-reader identity capture yields an identical '
                           'WorkspaceService AST. All other projection owners and the resolver are '
                           'byte-identical. The batch is a foreground sample-read API; projection '
                           'construction, codecs, metadata values, scientific source verification and cache '
                           'formats are unchanged. Independently reviewed by the integration owner. Typed '
                           'lifecycle recovery separately reopens fully verified sidecars when old live '
                           'witnesses become stale; it grants no projection compatibility or authority.',
              'evidence': ('git:82d541e8300eb1b6930ff7f1bd35f974a6ca343e',
                           'docs/dev/trace-click-latency-2026-10-15.md',
                           'python/tests/test_workspace_projection_contract.py',
                           'python/tests/test_workspace_refresh_cache.py',
                           'python/tests/test_workspace_explore_queries.py')},
             {'id': 'direct-trace-read-compatibility-2026-10-15',
              'decision': 'compatible',
              'reviewed_build': ('6f8a583c021153c373ddc90e5f68aef1be8d690ed2882cbfb43eb814cb240230',
                                 'a49da9dbddefd6fb8d617e13e4956bcf07a9110c8bbf8f9d82207f3281942ae9',
                                 '8cb62575cf0fc6198a7e2d4d51e20d7ff14ad6172200bc917d13b3b2b9a372cd',
                                 '5c1934805538f2852c9d5ca43f7ecf46d9413a97fc21c18c1708611e8a16d008',
                                 '04faa42a70bbd6f63044df7b1e67640b4a0f49b919b8f8c86294557f5a2ba024'),
              'legacy_owners': ('7dbf2d4d17fb0f06f084b0fd74a9e2376899afe07cba8257eb3c8fd803e55139',
                                'a49da9dbddefd6fb8d617e13e4956bcf07a9110c8bbf8f9d82207f3281942ae9',
                                '8cb62575cf0fc6198a7e2d4d51e20d7ff14ad6172200bc917d13b3b2b9a372cd',
                                '1f7da71b300a2c617cc6f67cf70a2790d609f3d115828e1b092a518003178be8'),
              'legacy_contract': 'd612c67e1297f3f64eb96339150a9b9a007d55003e8c5d38f21a8aa695d55f37',
              'rationale': 'Relative to bf5064d, changes in workspace_service are restricted to exact '
                           'foreground H5 sample readers, trace_batch and their canonical identity captures. '
                           'Removing these trace-only nodes produces an identical whole-file AST. Other '
                           'projection owners and resolver are byte-identical. Metadata construction, '
                           'codecs, source projections and cache formats are unchanged. The direct reader '
                           'separately preserves identity, units, finite values, per-window and closing '
                           'source witnesses; it grants no projection authority.',
              'evidence': ('git:bf5064d7ad9ef4f6541395496bcd56c4c39a9003',
                           'docs/dev/trace-direct-read-2026-10-15.md',
                           'python/tests/test_workspace_projection_contract.py',
                           'python/tests/test_workspace_refresh_cache.py',
                           'python/tests/test_workspace_service.py')},
             {'id': 'native-trace-read-compatibility-2026-10-15',
              'decision': 'compatible',
              'reviewed_build': ('6f8a583c021153c373ddc90e5f68aef1be8d690ed2882cbfb43eb814cb240230',
                                 'a49da9dbddefd6fb8d617e13e4956bcf07a9110c8bbf8f9d82207f3281942ae9',
                                 '8cb62575cf0fc6198a7e2d4d51e20d7ff14ad6172200bc917d13b3b2b9a372cd',
                                 '4465a19b6a350561c0fd2c2bb8cc289fddce632cda1b56ee8f20fb9f12db1e71',
                                 '04faa42a70bbd6f63044df7b1e67640b4a0f49b919b8f8c86294557f5a2ba024'),
              'legacy_owners': ('7dbf2d4d17fb0f06f084b0fd74a9e2376899afe07cba8257eb3c8fd803e55139',
                                'a49da9dbddefd6fb8d617e13e4956bcf07a9110c8bbf8f9d82207f3281942ae9',
                                '8cb62575cf0fc6198a7e2d4d51e20d7ff14ad6172200bc917d13b3b2b9a372cd',
                                '1f7da71b300a2c617cc6f67cf70a2790d609f3d115828e1b092a518003178be8'),
              'legacy_contract': 'd612c67e1297f3f64eb96339150a9b9a007d55003e8c5d38f21a8aa695d55f37',
              'rationale': 'Relative to bf5064d, removing only foreground trace sample readers, trace_batch '
                           'and their canonical identity captures yields an identical whole-file AST. Other '
                           'projection owners and resolver are byte-identical. Native decompression affects '
                           'only exact trace sample reading, with separate type, filter, unit, finite and '
                           'closing source checks. No metadata projection, codec, membership or cache '
                           'authority changes.',
              'evidence': ('git:bf5064d7ad9ef4f6541395496bcd56c4c39a9003',
                           'docs/architecture/trace-worker-execution.md',
                           'python/tests/test_trace_native.py',
                           'python/tests/test_workspace_projection_contract.py',
                           'python/tests/test_workspace_service.py')},
             {'id': 'prepared-display-compatibility-2026-10-15',
              'decision': 'compatible',
              'reviewed_build': ('6f8a583c021153c373ddc90e5f68aef1be8d690ed2882cbfb43eb814cb240230',
                                 'a49da9dbddefd6fb8d617e13e4956bcf07a9110c8bbf8f9d82207f3281942ae9',
                                 '8cb62575cf0fc6198a7e2d4d51e20d7ff14ad6172200bc917d13b3b2b9a372cd',
                                 'f74371e38102b31877092bd8a82d4ce6f61bfa0148c09707c711cf24a4e5e200',
                                 '04faa42a70bbd6f63044df7b1e67640b4a0f49b919b8f8c86294557f5a2ba024'),
              'legacy_owners': ('7dbf2d4d17fb0f06f084b0fd74a9e2376899afe07cba8257eb3c8fd803e55139',
                                'a49da9dbddefd6fb8d617e13e4956bcf07a9110c8bbf8f9d82207f3281942ae9',
                                '8cb62575cf0fc6198a7e2d4d51e20d7ff14ad6172200bc917d13b3b2b9a372cd',
                                '1f7da71b300a2c617cc6f67cf70a2790d609f3d115828e1b092a518003178be8'),
              'legacy_contract': 'd612c67e1297f3f64eb96339150a9b9a007d55003e8c5d38f21a8aa695d55f37',
              'rationale': 'Relative to 8c77785, removing only WorkspaceService.trace_batch yields an '
                           'identical whole-file AST. Its changes add optional diagnostic stage clocks only. '
                           'Other projection owners and resolver are byte-identical. Prepared display reads '
                           'are separate from metadata projection, codec, membership and cache authority.',
              'evidence': ('git:8c77785cec23a4e804ddd6d199259bfcd30707bf',
                           'docs/architecture/trace-worker-execution.md',
                           'python/tests/test_trace_native.py',
                           'python/tests/test_workspace_projection_contract.py',
                           'python/tests/test_workspace_service.py')},
             {'id': 'geometry-display-compatibility-2026-10-15',
              'decision': 'compatible',
              'reviewed_build': ('6f8a583c021153c373ddc90e5f68aef1be8d690ed2882cbfb43eb814cb240230',
                                 'a49da9dbddefd6fb8d617e13e4956bcf07a9110c8bbf8f9d82207f3281942ae9',
                                 '8cb62575cf0fc6198a7e2d4d51e20d7ff14ad6172200bc917d13b3b2b9a372cd',
                                 '3c9fc897975c3345b6290e33c8b10fa63f4b93386642eefed112ae29fcb29121',
                                 '04faa42a70bbd6f63044df7b1e67640b4a0f49b919b8f8c86294557f5a2ba024'),
              'legacy_owners': ('7dbf2d4d17fb0f06f084b0fd74a9e2376899afe07cba8257eb3c8fd803e55139',
                                'a49da9dbddefd6fb8d617e13e4956bcf07a9110c8bbf8f9d82207f3281942ae9',
                                '8cb62575cf0fc6198a7e2d4d51e20d7ff14ad6172200bc917d13b3b2b9a372cd',
                                '1f7da71b300a2c617cc6f67cf70a2790d609f3d115828e1b092a518003178be8'),
              'legacy_contract': 'd612c67e1297f3f64eb96339150a9b9a007d55003e8c5d38f21a8aa695d55f37',
              'rationale': 'Relative to 9097d52, removing only _response_window_reader yields an identical '
                           'whole-file AST. The function consumes optional native unit-checked finite f64 '
                           'values instead of compound records; the generic reader retains its validations. '
                           'Other projection owners and resolver are byte-identical. Display geometry is a '
                           'separate response representation and changes no metadata projection, codec, '
                           'membership or cache authority.',
              'evidence': ('git:9097d5245deea6dc594a9ae17e63158804e6190b',
                           'docs/architecture/trace-worker-execution.md',
                           'python/tests/test_trace_native.py',
                           'python/tests/test_workspace_projection_contract.py',
                           'python/tests/test_workspace_service.py')},
             {'id': 'foreground-trace-qos-projection-compatibility-2026-10-15',
              'decision': 'compatible',
              'reviewed_build': ('6f8a583c021153c373ddc90e5f68aef1be8d690ed2882cbfb43eb814cb240230',
                                 'a49da9dbddefd6fb8d617e13e4956bcf07a9110c8bbf8f9d82207f3281942ae9',
                                 '8cb62575cf0fc6198a7e2d4d51e20d7ff14ad6172200bc917d13b3b2b9a372cd',
                                 'a15fe9699c8fdd5134ddc4e8a6640e0de630af784d0c116cb601da4899eb181c',
                                 '04faa42a70bbd6f63044df7b1e67640b4a0f49b919b8f8c86294557f5a2ba024'),
              'legacy_owners': ('7dbf2d4d17fb0f06f084b0fd74a9e2376899afe07cba8257eb3c8fd803e55139',
                                'a49da9dbddefd6fb8d617e13e4956bcf07a9110c8bbf8f9d82207f3281942ae9',
                                '8cb62575cf0fc6198a7e2d4d51e20d7ff14ad6172200bc917d13b3b2b9a372cd',
                                '1f7da71b300a2c617cc6f67cf70a2790d609f3d115828e1b092a518003178be8'),
              'legacy_contract': 'd612c67e1297f3f64eb96339150a9b9a007d55003e8c5d38f21a8aa695d55f37',
              'rationale': 'Relative to clean 5c78fd689c0c9c725272a7a7bdde359fe8b93e0e, workspace_service only '
                           'adds foreground=False keyword defaults to _response_window_reader and '
                           'WorkspaceService.trace_batch plus one conditional foreground=True forwarding '
                           'expression in each. Removing exactly those four AST edits yields an identical '
                           'whole-file AST; no method bodies are excluded. All other ordered projection owners '
                           'and resolver are byte-identical. Optional foreground scheduling changes no metadata '
                           'projection, codec, membership, source validation or cache authority.',
              'evidence': ('git:5c78fd689c0c9c725272a7a7bdde359fe8b93e0e',
                           'docs/dev/foreground-trace-qos-projection-compatibility-2026-10-15.md',
                           'docs/architecture/trace-worker-execution.md',
                           'python/tests/test_workspace_projection_contract.py',
                           'python/tests/test_workspace_refresh_cache.py',
                           'python/tests/test_trace_native.py',
                           'python/tests/test_trace_views.py')},
             {'id': 'metadata-digest-signature-cache-projection-compatibility-2026-10-16',
              'decision': 'compatible',
              'reviewed_build': ('6f8a583c021153c373ddc90e5f68aef1be8d690ed2882cbfb43eb814cb240230',
                                 'a49da9dbddefd6fb8d617e13e4956bcf07a9110c8bbf8f9d82207f3281942ae9',
                                 '8cb62575cf0fc6198a7e2d4d51e20d7ff14ad6172200bc917d13b3b2b9a372cd',
                                 'abf29bafbe61f61de2aa730c500680568632ceec6f89f0c72098f1069c8d6dc1',
                                 '04faa42a70bbd6f63044df7b1e67640b4a0f49b919b8f8c86294557f5a2ba024'),
              'legacy_owners': ('7dbf2d4d17fb0f06f084b0fd74a9e2376899afe07cba8257eb3c8fd803e55139',
                                'a49da9dbddefd6fb8d617e13e4956bcf07a9110c8bbf8f9d82207f3281942ae9',
                                '8cb62575cf0fc6198a7e2d4d51e20d7ff14ad6172200bc917d13b3b2b9a372cd',
                                '1f7da71b300a2c617cc6f67cf70a2790d609f3d115828e1b092a518003178be8'),
              'legacy_contract': 'd612c67e1297f3f64eb96339150a9b9a007d55003e8c5d38f21a8aa695d55f37',
              'rationale': 'Relative to clean 2fe57feee58a95247aef8612e0af31b4617cf8af, workspace_service only lets '
                           'refresh reuse a metadata file digest verified earlier in this process when the file signature '
                           '(path, device, inode, size, mtime and ctime) is unchanged, mirroring the existing recording '
                           'signature cache, and still compares that digest with the manifest. Projection keys, codecs, '
                           'membership, source validation and cache authority are unchanged; all other ordered owners and '
                           'the resolver are byte-identical.',
              'evidence': ('git:2fe57feee58a95247aef8612e0af31b4617cf8af',
                           'python/tests/test_workspace_projection_contract.py',
                           'python/tests/test_workspace_refresh_cache.py')},
             {'id': 'tag-time-filter-and-catalog-memo-projection-compatibility-2026-10-17',
              'decision': 'compatible',
              'reviewed_build': ('6f8a583c021153c373ddc90e5f68aef1be8d690ed2882cbfb43eb814cb240230',
                                 'a49da9dbddefd6fb8d617e13e4956bcf07a9110c8bbf8f9d82207f3281942ae9',
                                 '8cb62575cf0fc6198a7e2d4d51e20d7ff14ad6172200bc917d13b3b2b9a372cd',
                                 'cd48922db39a9089d177ed680af2ea04ab079655eea8925a493cb6db4784f570',
                                 '04faa42a70bbd6f63044df7b1e67640b4a0f49b919b8f8c86294557f5a2ba024'),
              'legacy_owners': ('7dbf2d4d17fb0f06f084b0fd74a9e2376899afe07cba8257eb3c8fd803e55139',
                                'a49da9dbddefd6fb8d617e13e4956bcf07a9110c8bbf8f9d82207f3281942ae9',
                                '8cb62575cf0fc6198a7e2d4d51e20d7ff14ad6172200bc917d13b3b2b9a372cd',
                                '1f7da71b300a2c617cc6f67cf70a2790d609f3d115828e1b092a518003178be8'),
              'legacy_contract': 'd612c67e1297f3f64eb96339150a9b9a007d55003e8c5d38f21a8aa695d55f37',
              'rationale': 'Relative to clean 9c462df72c5e755dd76637fe2b45ec5974a8f8a0, workspace_service only admits '
                           'shared tag-time fields in validate_tag_filter_predicate and annotation predicate validation '
                           '(object samples plus check_time_nodes), and lets the canonical shared-tag filter fallback '
                           'evaluate tag-time leaves against hydrated chip times. Projection keys, codecs, membership, '
                           'source validation and cache authority are unchanged; all other ordered owners and the '
                           'resolver are byte-identical. '
                           'Merged with the catalog memo (whose memo keys omit filter-only tag-time fields): '
                           'Relative to clean 9c462df, workspace_service only changes the body of '
                           'WorkspaceService._with_annotation_fields: annotation catalog fields are memoized per '
                           'field under an app-supplied native generation witness and recomputed otherwise. '
                           'Restoring that one method body yields the clean file byte for byte. Projection keys, '
                           'codecs, membership, source validation and cache authority are unchanged; all other '
                           'ordered owners and the resolver are byte-identical.',
              'evidence': ('git:9c462df72c5e755dd76637fe2b45ec5974a8f8a0',
                           'python/tests/test_workspace_tag_times.py',
                           'docs/dev/request-decoupling-audit.md',
                           'python/tests/test_workspace_slow_read_memos.py',
                           'python/tests/test_workspace_projection_contract.py',
                           'python/tests/test_workspace_refresh_cache.py')},
             {'id': 'typed-sidecar-budget-fallback-projection-compatibility-2026-10-18',
              'decision': 'compatible',
              'reviewed_build': ('6f8a583c021153c373ddc90e5f68aef1be8d690ed2882cbfb43eb814cb240230',
                                 'a49da9dbddefd6fb8d617e13e4956bcf07a9110c8bbf8f9d82207f3281942ae9',
                                 '8cb62575cf0fc6198a7e2d4d51e20d7ff14ad6172200bc917d13b3b2b9a372cd',
                                 'ed92e4d91ba104d931ee5e22593b4c62d18752263232a65cc84caec7cf4d176a',
                                 '04faa42a70bbd6f63044df7b1e67640b4a0f49b919b8f8c86294557f5a2ba024'),
              'legacy_owners': ('7dbf2d4d17fb0f06f084b0fd74a9e2376899afe07cba8257eb3c8fd803e55139',
                                'a49da9dbddefd6fb8d617e13e4956bcf07a9110c8bbf8f9d82207f3281942ae9',
                                '8cb62575cf0fc6198a7e2d4d51e20d7ff14ad6172200bc917d13b3b2b9a372cd',
                                '1f7da71b300a2c617cc6f67cf70a2790d609f3d115828e1b092a518003178be8'),
              'legacy_contract': 'd612c67e1297f3f64eb96339150a9b9a007d55003e8c5d38f21a8aa695d55f37',
              'rationale': 'Relative to a7aca9b (reviewed build tag-time-filter-and-catalog-memo-projection-compatibility-2026-10-17), workspace_service only '
                           'catches a typed sidecar preparation failure during refresh, publishing the verified native '
                           'generation without typed reads and recording typed_metadata_index unavailable with its error. '
                           'Projection keys, codecs, membership, source validation and cache authority are unchanged; all '
                           'other ordered owners and the resolver are byte-identical.',
              'evidence': ('git:a7aca9b',
                           'python/tests/test_workspace_typed_index_budget.py',
                           'python/disco/metadata/CONTRACT.md',
                           'python/tests/test_workspace_projection_contract.py')},
             {'id': 'protocol-state-freshness-compatibility-2026-10-18',
              'decision': 'compatible',
              'reviewed_build': ('6f8a583c021153c373ddc90e5f68aef1be8d690ed2882cbfb43eb814cb240230',
                                 'a49da9dbddefd6fb8d617e13e4956bcf07a9110c8bbf8f9d82207f3281942ae9',
                                 '8cb62575cf0fc6198a7e2d4d51e20d7ff14ad6172200bc917d13b3b2b9a372cd',
                                 '0cd23c6f977e71b8d6be277328ff870554e70b0fe5ff16a54209f943174b5ba7',
                                 '04faa42a70bbd6f63044df7b1e67640b4a0f49b919b8f8c86294557f5a2ba024'),
              'legacy_owners': ('7dbf2d4d17fb0f06f084b0fd74a9e2376899afe07cba8257eb3c8fd803e55139',
                                'a49da9dbddefd6fb8d617e13e4956bcf07a9110c8bbf8f9d82207f3281942ae9',
                                '8cb62575cf0fc6198a7e2d4d51e20d7ff14ad6172200bc917d13b3b2b9a372cd',
                                '1f7da71b300a2c617cc6f67cf70a2790d609f3d115828e1b092a518003178be8'),
              'legacy_contract': 'd612c67e1297f3f64eb96339150a9b9a007d55003e8c5d38f21a8aa695d55f37',
              'rationale': 'Relative to clean a7aca9b, workspace_service publishes the same refreshed rows, '
                           'cells, protocols and fingerprints as deep-frozen FrozenDict/FrozenList copies '
                           'after every projection, index and SQL check has completed (projection cache '
                           'writes still receive the plain projections), counts every read-model assignment '
                           'with a monotonic publication serial, adds the read-only query_view memo over '
                           'query_result, and raises typed WorkspaceNotReady/LockBusy (RuntimeError '
                           'subclasses). Refresh publication freezes rows in place, releasing each plain row '
                           'as it is frozen. Projection keys, codecs, decoded values, membership, source '
                           'validation, index generation and cache authority are unchanged; all other '
                           'ordered owners and the resolver are byte-identical. Also merges '
                           'claude/typed-index-budget (#110) unchanged.',
              'evidence': ('git:a7aca9b',
                           'python/tests/test_workspace_slow_read_memos.py',
                           'python/tests/test_workspace_refresh_cache.py',
                           'python/tests/test_workspace_projection_contract.py')},
             {'id': 'refresh-scoping-compatibility-2026-10-18',
              'decision': 'compatible',
              'reviewed_build': ('6f8a583c021153c373ddc90e5f68aef1be8d690ed2882cbfb43eb814cb240230',
                                 'a49da9dbddefd6fb8d617e13e4956bcf07a9110c8bbf8f9d82207f3281942ae9',
                                 '8cb62575cf0fc6198a7e2d4d51e20d7ff14ad6172200bc917d13b3b2b9a372cd',
                                 'e89b33999a7bea49634e9458327739358542d445de4d1725f546b268b9b8e1c8',
                                 '04faa42a70bbd6f63044df7b1e67640b4a0f49b919b8f8c86294557f5a2ba024'),
              'legacy_owners': ('7dbf2d4d17fb0f06f084b0fd74a9e2376899afe07cba8257eb3c8fd803e55139',
                                'a49da9dbddefd6fb8d617e13e4956bcf07a9110c8bbf8f9d82207f3281942ae9',
                                '8cb62575cf0fc6198a7e2d4d51e20d7ff14ad6172200bc917d13b3b2b9a372cd',
                                '1f7da71b300a2c617cc6f67cf70a2790d609f3d115828e1b092a518003178be8'),
              'legacy_contract': 'd612c67e1297f3f64eb96339150a9b9a007d55003e8c5d38f21a8aa695d55f37',
              'rationale': 'Relative to claude/protocol-state-freshness (receipt '
                           'protocol-state-freshness-compatibility-2026-10-18), workspace_service only (1) '
                           'skips re-decoding source projections in refresh when every source key (database '
                           'record including manifest, metadata and recording stat signatures, projection '
                           'contract) and the sealed index generation equal the last successful publication, '
                           'reusing the already published frozen rows/cells/fingerprints while still running '
                           'protocol SQL validation and the all-source final stat checks, keeping the '
                           'previous objects and publication serial unless the SQL protocol result changed; '
                           'and (2) adds verify_sources, an O(sources) registration/stat precheck that runs '
                           'the complete refresh on any difference. Projection keys, codecs, decoded values, '
                           'membership, index generation and cache authority are unchanged; all other '
                           'ordered owners and the resolver are byte-identical. A reopened or rebuilt typed '
                           'metadata generation is still published on the reuse path.',
              'evidence': ('git:claude/protocol-state-freshness',
                           'python/tests/test_workspace_refresh_cache.py',
                           'python/tests/test_workspace_slow_read_memos.py',
                           'python/tests/test_workspace_projection_contract.py',
                           'python/tests/test_workspace_explore_queries.py')},
             {'id': 'navigation-scope-cache-compatibility-2026-10-18',
              'decision': 'compatible',
              'reviewed_build': ('6f8a583c021153c373ddc90e5f68aef1be8d690ed2882cbfb43eb814cb240230',
                                 'a49da9dbddefd6fb8d617e13e4956bcf07a9110c8bbf8f9d82207f3281942ae9',
                                 '8cb62575cf0fc6198a7e2d4d51e20d7ff14ad6172200bc917d13b3b2b9a372cd',
                                 '160c0f63e502f4201f44038d2d9d417b606f008550742bd5cea7510b164d1b95',
                                 '04faa42a70bbd6f63044df7b1e67640b4a0f49b919b8f8c86294557f5a2ba024'),
              'legacy_owners': ('7dbf2d4d17fb0f06f084b0fd74a9e2376899afe07cba8257eb3c8fd803e55139',
                                'a49da9dbddefd6fb8d617e13e4956bcf07a9110c8bbf8f9d82207f3281942ae9',
                                '8cb62575cf0fc6198a7e2d4d51e20d7ff14ad6172200bc917d13b3b2b9a372cd',
                                '1f7da71b300a2c617cc6f67cf70a2790d609f3d115828e1b092a518003178be8'),
              'legacy_contract': 'd612c67e1297f3f64eb96339150a9b9a007d55003e8c5d38f21a8aa695d55f37',
              'rationale': 'Relative to claude/refresh-scoping (receipt '
                           'refresh-scoping-compatibility-2026-10-18), workspace_service only adds '
                           'query_members (a read-only member set shared per cached query view) and stops '
                           'counting the explore publication token as a published read-model attribute. '
                           'Projection keys, codecs, decoded values, membership, index generation and cache '
                           'authority are unchanged; all other ordered owners and the resolver are '
                           'byte-identical.',
              'evidence': ('git:claude/refresh-scoping',
                           'python/tests/test_workspace_search.py',
                           'python/tests/test_workspace_slow_read_memos.py',
                           'python/tests/test_workspace_projection_contract.py')},
             {'id': 'overview-incremental-compatibility-2026-10-18',
              'decision': 'compatible',
              'reviewed_build': ('6f8a583c021153c373ddc90e5f68aef1be8d690ed2882cbfb43eb814cb240230',
                                 'a49da9dbddefd6fb8d617e13e4956bcf07a9110c8bbf8f9d82207f3281942ae9',
                                 '8cb62575cf0fc6198a7e2d4d51e20d7ff14ad6172200bc917d13b3b2b9a372cd',
                                 '42cc153d702d0f016c7a188ab4d42010be52d7bf0907c70daceb1eefcfb6349a',
                                 '04faa42a70bbd6f63044df7b1e67640b4a0f49b919b8f8c86294557f5a2ba024'),
              'legacy_owners': ('7dbf2d4d17fb0f06f084b0fd74a9e2376899afe07cba8257eb3c8fd803e55139',
                                'a49da9dbddefd6fb8d617e13e4956bcf07a9110c8bbf8f9d82207f3281942ae9',
                                '8cb62575cf0fc6198a7e2d4d51e20d7ff14ad6172200bc917d13b3b2b9a372cd',
                                '1f7da71b300a2c617cc6f67cf70a2790d609f3d115828e1b092a518003178be8'),
              'legacy_contract': 'd612c67e1297f3f64eb96339150a9b9a007d55003e8c5d38f21a8aa695d55f37',
              'rationale': 'Relative to claude/navigation-scope-cache (receipt '
                           'navigation-scope-cache-compatibility-2026-10-18), workspace_service only adds '
                           '_navigation_rows and a curation=False option of _tree_rows that filters the '
                           'published rows of the cached query view without decorating curation '
                           '(navigation/explore readers never read it), and uses it for scoped tree-field '
                           'catalogs. It also keys the epoch-page identity cache on the publication serial, '
                           'skipping per-member fingerprint comparison on hits for frozen publications. '
                           'Projection keys, codecs, decoded values, membership, index generation and cache '
                           'authority are unchanged; all other ordered owners and the resolver are '
                           'byte-identical.',
              'evidence': ('git:claude/navigation-scope-cache',
                           'python/tests/test_workspace_slow_read_memos.py',
                           'python/tests/test_workspace_tree_navigation_cache.py',
                           'python/tests/test_workspace_projection_contract.py')},
             {'id': 'source-signature-compatibility-2026-10-18',
              'decision': 'compatible',
              'reviewed_build': ('6f8a583c021153c373ddc90e5f68aef1be8d690ed2882cbfb43eb814cb240230',
                                 'a49da9dbddefd6fb8d617e13e4956bcf07a9110c8bbf8f9d82207f3281942ae9',
                                 '8cb62575cf0fc6198a7e2d4d51e20d7ff14ad6172200bc917d13b3b2b9a372cd',
                                 '69124309ea029c19ccf48a94b43091e64b63e301eee13ca5c7076cea12f53a5b',
                                 '04faa42a70bbd6f63044df7b1e67640b4a0f49b919b8f8c86294557f5a2ba024'),
              'legacy_owners': ('7dbf2d4d17fb0f06f084b0fd74a9e2376899afe07cba8257eb3c8fd803e55139',
                                'a49da9dbddefd6fb8d617e13e4956bcf07a9110c8bbf8f9d82207f3281942ae9',
                                '8cb62575cf0fc6198a7e2d4d51e20d7ff14ad6172200bc917d13b3b2b9a372cd',
                                '1f7da71b300a2c617cc6f67cf70a2790d609f3d115828e1b092a518003178be8'),
              'legacy_contract': 'd612c67e1297f3f64eb96339150a9b9a007d55003e8c5d38f21a8aa695d55f37',
              'rationale': 'Relative to claude/overview-incremental (receipt '
                           'overview-incremental-compatibility-2026-10-18), workspace_service only adds '
                           'preverify_sources/preverify_epoch_source (memory-only whole-file hashing outside '
                           'the workspace lock with an identical stat before and after) and lets '
                           '_verified_source accept such a result when its fresh stat under the lock is '
                           'identical. Projection keys, codecs, decoded values, membership, index '
                           'generation, source identity checks and cache authority are unchanged; all other '
                           'ordered owners and the resolver are byte-identical.',
              'evidence': ('git:claude/overview-incremental',
                           'python/tests/test_workspace_refresh_cache.py',
                           'python/tests/test_workspace_slow_read_memos.py',
                           'python/tests/test_workspace_projection_contract.py')},
             {'id': 'predicate-path-eligibility-projection-compatibility-2026-10-18',
              'decision': 'compatible',
              'reviewed_build': ('6f8a583c021153c373ddc90e5f68aef1be8d690ed2882cbfb43eb814cb240230',
                                 'a49da9dbddefd6fb8d617e13e4956bcf07a9110c8bbf8f9d82207f3281942ae9',
                                 '8cb62575cf0fc6198a7e2d4d51e20d7ff14ad6172200bc917d13b3b2b9a372cd',
                                 'ad6065179b8722faca45f0603aa63750e82432ecb5560b919a5e7270b16ba412',
                                 '04faa42a70bbd6f63044df7b1e67640b4a0f49b919b8f8c86294557f5a2ba024'),
              'legacy_owners': ('7dbf2d4d17fb0f06f084b0fd74a9e2376899afe07cba8257eb3c8fd803e55139',
                                'a49da9dbddefd6fb8d617e13e4956bcf07a9110c8bbf8f9d82207f3281942ae9',
                                '8cb62575cf0fc6198a7e2d4d51e20d7ff14ad6172200bc917d13b3b2b9a372cd',
                                '1f7da71b300a2c617cc6f67cf70a2790d609f3d115828e1b092a518003178be8'),
              'legacy_contract': 'd612c67e1297f3f64eb96339150a9b9a007d55003e8c5d38f21a8aa695d55f37',
              'rationale': 'Relative to gh/ms5 (reviewed build source-signature-compatibility-2026-10-18), workspace_service only adds cached unfiltered active-source eligibility per publication and source scope, whole-catalog predicate scopes selected by source, and the cached universe and tree order passed to tag predicates and annotation catalog fields. Projection keys, codecs, membership, source validation and cache authority are unchanged; all other ordered owners and the resolver are byte-identical.',
              'evidence': ('git:gh/ms5',
                           'python/tests/test_workspace_predicate_paths.py',
                           'python/disco/navigation/CONTRACT.md',
                           'python/tests/test_workspace_projection_contract.py')},
             {'id': 'counted-preview-publication-revision-projection-compatibility-2026-10-18',
              'decision': 'compatible',
              'reviewed_build': ('6f8a583c021153c373ddc90e5f68aef1be8d690ed2882cbfb43eb814cb240230',
                                 'a49da9dbddefd6fb8d617e13e4956bcf07a9110c8bbf8f9d82207f3281942ae9',
                                 '8cb62575cf0fc6198a7e2d4d51e20d7ff14ad6172200bc917d13b3b2b9a372cd',
                                 '999198962be9f0f2bf13444413a9ac088e479c6d321cc0defe81bd3abeb74d71',
                                 '04faa42a70bbd6f63044df7b1e67640b4a0f49b919b8f8c86294557f5a2ba024'),
              'legacy_owners': ('7dbf2d4d17fb0f06f084b0fd74a9e2376899afe07cba8257eb3c8fd803e55139',
                                'a49da9dbddefd6fb8d617e13e4956bcf07a9110c8bbf8f9d82207f3281942ae9',
                                '8cb62575cf0fc6198a7e2d4d51e20d7ff14ad6172200bc917d13b3b2b9a372cd',
                                '1f7da71b300a2c617cc6f67cf70a2790d609f3d115828e1b092a518003178be8'),
              'legacy_contract': 'd612c67e1297f3f64eb96339150a9b9a007d55003e8c5d38f21a8aa695d55f37',
              'rationale': "Relative to claude/query (reviewed build counted-preview-publication-revision-projection-compatibility-2026-10-18), workspace_service only adds the counted predicate paths: summary-only previews counted on the typed index with the publication-identity tree revision, query runs and inspection pages read from the typed index (sealed per-value/per-cell aggregates, keyset pages, server-owned pending counts jobs) and, for predicates with tag leaves, from the generation's tag states (mixed tag and metadata predicates page by chunked chronology walks with pending counts). Projection keys, codecs, membership, source validation and cache authority are unchanged; all other ordered owners and the resolver are byte-identical.",
              'evidence': ('git:claude/query',
                           'python/tests/test_workspace_counted_preview.py',
                           'python/disco/navigation/CONTRACT.md',
                           'python/tests/test_workspace_projection_contract.py')},
             {'id': 'paged-cell-lists-compatibility-2026-10-19',
              'decision': 'compatible',
              'reviewed_build': ('6f8a583c021153c373ddc90e5f68aef1be8d690ed2882cbfb43eb814cb240230',
                                 'a49da9dbddefd6fb8d617e13e4956bcf07a9110c8bbf8f9d82207f3281942ae9',
                                 '8cb62575cf0fc6198a7e2d4d51e20d7ff14ad6172200bc917d13b3b2b9a372cd',
                                 '25838656ac4bf9e98099c182a689fb79477aa29be03d3b0069d0fa9a1850caeb',
                                 '04faa42a70bbd6f63044df7b1e67640b4a0f49b919b8f8c86294557f5a2ba024'),
              'legacy_owners': ('7dbf2d4d17fb0f06f084b0fd74a9e2376899afe07cba8257eb3c8fd803e55139',
                                'a49da9dbddefd6fb8d617e13e4956bcf07a9110c8bbf8f9d82207f3281942ae9',
                                '8cb62575cf0fc6198a7e2d4d51e20d7ff14ad6172200bc917d13b3b2b9a372cd',
                                '1f7da71b300a2c617cc6f67cf70a2790d609f3d115828e1b092a518003178be8'),
              'legacy_contract': 'd612c67e1297f3f64eb96339150a9b9a007d55003e8c5d38f21a8aa695d55f37',
              'rationale': 'Relative to claude/protocol-state-v5, workspace_service only lets epoch_page '
                           'return an optional window of its include_cells list (cells_page=(limit, after)): '
                           "cells in first appearance along the page's epoch order, with cells_total and "
                           'cells_next, from the same serial-keyed per-cell count memo (which now also keeps '
                           'that order). Without cells_page the sorted full list is unchanged. Projection '
                           'keys, codecs, decoded values, membership, index generation, source identity '
                           'checks and cache authority are unchanged; all other ordered owners and the '
                           'resolver are byte-identical.',
              'evidence': ('git:claude/protocol-state-v5',
                           'python/tests/test_workspace_refresh_cache.py',
                           'python/tests/test_workspace_slow_read_memos.py',
                           'python/tests/test_workspace_projection_contract.py')},
             {'id': 'robustness-0.1.21-integrated-projection-compatibility-2026-10-20',
              'decision': 'compatible',
              'reviewed_build': ('6f8a583c021153c373ddc90e5f68aef1be8d690ed2882cbfb43eb814cb240230',
                                 'a49da9dbddefd6fb8d617e13e4956bcf07a9110c8bbf8f9d82207f3281942ae9',
                                 '8cb62575cf0fc6198a7e2d4d51e20d7ff14ad6172200bc917d13b3b2b9a372cd',
                                 'dfb59806ca9119a3c39475907aaf73c4d238e7961d64feb56753970393ad7dde',
                                 '04faa42a70bbd6f63044df7b1e67640b4a0f49b919b8f8c86294557f5a2ba024'),
              'legacy_owners': ('7dbf2d4d17fb0f06f084b0fd74a9e2376899afe07cba8257eb3c8fd803e55139',
                                'a49da9dbddefd6fb8d617e13e4956bcf07a9110c8bbf8f9d82207f3281942ae9',
                                '8cb62575cf0fc6198a7e2d4d51e20d7ff14ad6172200bc917d13b3b2b9a372cd',
                                '1f7da71b300a2c617cc6f67cf70a2790d609f3d115828e1b092a518003178be8'),
              'legacy_contract': 'd612c67e1297f3f64eb96339150a9b9a007d55003e8c5d38f21a8aa695d55f37',
              'rationale': 'Compared with reviewed rehearsal 1a597b3, only workspace_service among the four ordered '
                           'owners changes: optional protocol cell-list windows retain the full-list default; refresh '
                           'prepares derived frozen row/cell/fingerprint lookup maps after publication; source '
                           'cardinality reads use exact frozen counts; mixed-query count jobs capture immutable inputs '
                           'under the request lock then compute with cloned typed leases outside it, retaining generation '
                           'fences. Projection construction inputs, codecs, decoded values, membership, source identity '
                           'and cache admission are unchanged. recording_workspace, projection_cache, metadata_objects '
                           'and the resolver are byte-identical. Historical receipt vectors remain untouched; unknown '
                           'builds still use the five-witness fallback.',
              'evidence': ('git:1a597b3',
                           'git:233ed7c',
                           'python/tests/test_workspace_projection_contract.py',
                           'python/tests/test_workspace_refresh_cache.py',
                           'python/tests/test_workspace_slow_read_memos.py',
                           'python/tests/test_workspace_predicate_publication.py',
                           'python/tests/test_workspace_query_run.py',
                           'python/disco/navigation/CONTRACT.md')},
             {'id': 'robustness-0.1.21-cold-seek-projection-compatibility-2026-10-20',
              'decision': 'compatible',
              'reviewed_build': ('6f8a583c021153c373ddc90e5f68aef1be8d690ed2882cbfb43eb814cb240230',
                                 'a49da9dbddefd6fb8d617e13e4956bcf07a9110c8bbf8f9d82207f3281942ae9',
                                 '8cb62575cf0fc6198a7e2d4d51e20d7ff14ad6172200bc917d13b3b2b9a372cd',
                                 'c59942104925d95b13a8df87b0779c03ece575dbe0924087e51ef8da426a9e7c',
                                 '04faa42a70bbd6f63044df7b1e67640b4a0f49b919b8f8c86294557f5a2ba024'),
              'legacy_owners': ('7dbf2d4d17fb0f06f084b0fd74a9e2376899afe07cba8257eb3c8fd803e55139',
                                'a49da9dbddefd6fb8d617e13e4956bcf07a9110c8bbf8f9d82207f3281942ae9',
                                '8cb62575cf0fc6198a7e2d4d51e20d7ff14ad6172200bc917d13b3b2b9a372cd',
                                '1f7da71b300a2c617cc6f67cf70a2790d609f3d115828e1b092a518003178be8'),
              'legacy_contract': 'd612c67e1297f3f64eb96339150a9b9a007d55003e8c5d38f21a8aa695d55f37',
              'rationale': 'Compared with reviewed integrated build 8ce8684, only workspace_service among the four '
                           'ordered owners changes: mixed predicate pages seek already sealed typed chronology ranks in '
                           'bounded windows, apply active-source eligibility within each window and use direct cell scope '
                           'before seeking. Existing exact matching, order, continuation, anchor and bounds checks '
                           'remain. Projection construction inputs, codecs, decoded values, membership, source identity '
                           'and cache admission are unchanged; recording_workspace, projection_cache, metadata_objects '
                           'and resolver are byte-identical. Historical vectors remain intact and unknown builds keep the '
                           'five-witness fallback.',
              'evidence': ('git:8ce8684',
                           'git:bb49ed8',
                           'python/tests/test_workspace_projection_contract.py',
                           'python/tests/test_workspace_refresh_cache.py',
                           'python/tests/test_workspace_predicate_publication.py',
                           'python/tests/test_workspace_query_run.py',
                           'python/disco/navigation/CONTRACT.md')},
             {'id': 'robustness-0.1.21-eligible-retention-projection-compatibility-2026-10-20',
              'decision': 'compatible',
              'reviewed_build': ('6f8a583c021153c373ddc90e5f68aef1be8d690ed2882cbfb43eb814cb240230',
                                 'a49da9dbddefd6fb8d617e13e4956bcf07a9110c8bbf8f9d82207f3281942ae9',
                                 '8cb62575cf0fc6198a7e2d4d51e20d7ff14ad6172200bc917d13b3b2b9a372cd',
                                 '6a40853794d4483dac514af46cf8e9cca89da6e6d67264fe238d637b71779953',
                                 '04faa42a70bbd6f63044df7b1e67640b4a0f49b919b8f8c86294557f5a2ba024'),
              'legacy_owners': ('7dbf2d4d17fb0f06f084b0fd74a9e2376899afe07cba8257eb3c8fd803e55139',
                                'a49da9dbddefd6fb8d617e13e4956bcf07a9110c8bbf8f9d82207f3281942ae9',
                                '8cb62575cf0fc6198a7e2d4d51e20d7ff14ad6172200bc917d13b3b2b9a372cd',
                                '1f7da71b300a2c617cc6f67cf70a2790d609f3d115828e1b092a518003178be8'),
              'legacy_contract': 'd612c67e1297f3f64eb96339150a9b9a007d55003e8c5d38f21a8aa695d55f37',
              'rationale': 'Compared with the reviewed cold-seek build, only workspace_service among the four '
                           'ordered owners changes: canonical eligibility stores exact string UUIDs in a private '
                           'dict.fromkeys(ids).keys() atomic membership snapshot for any active-source subset, '
                           'preserving exact filtering, publication invalidation and the custom-filter frozenset '
                           'fallback. Frozen query rows reference the same immutable '
                           'published rows by ordered identities instead of retaining another complete row tuple. '
                           'Projection construction inputs, codecs, decoded values, ordering, membership, source '
                           'identity and cache admission are unchanged. recording_workspace, projection_cache, '
                           'metadata_objects and the resolver are byte-identical. Historical vectors remain intact '
                           'and unknown builds keep the five-witness fallback.',
              'evidence': ('git:322e27d4fb562cc43388179f5e0985e85c09b167',
                           'python/tests/test_workspace_eligible_retention.py',
                           'python/tests/test_workspace_projection_contract.py',
                           'python/tests/test_workspace_refresh_cache.py',
                           'python/disco/navigation/CONTRACT.md')},
             {'id': 'recorded-note-values-2026-12-01',
              'decision': 'breaking',
              'reviewed_build': ('bad39ada477961753507359f07d09fe767169841dcb22af0dd61df91567a972f',
                                 'a49da9dbddefd6fb8d617e13e4956bcf07a9110c8bbf8f9d82207f3281942ae9',
                                 '8cb62575cf0fc6198a7e2d4d51e20d7ff14ad6172200bc917d13b3b2b9a372cd',
                                 '81aee30da5ace0715fddb2fe686395c43ec4b8e72bbd2d302bf9f9ccb87637bb',
                                 '04faa42a70bbd6f63044df7b1e67640b4a0f49b919b8f8c86294557f5a2ba024'),
              'legacy_owners': None,
              'legacy_contract': None,
              'rationale': 'Source projections now retain owner-bound recorded note text and '
                           'cell-to-animal/preparation ancestry for exact note-value predicates. Older cached '
                           'source summaries omit this discovery projection and must rebuild. Original '
                           'timestamped metadata, epoch detail DTOs and scientific fingerprints are unchanged. '
                           'Note-free source summaries retain an empty projection. Independently reviewed for '
                           'ownership, native/typed matching and frozen scopes.',
              'evidence': ('python/disco/metadata/tests/test_recorded_notes.py',
                           'python/tests/test_workspace_explore_queries.py',
                           'python/tests/test_workspace_workbench.py',
                           'docs/dev/recorded-notes-2026-12-01/REPORT.md')})}
