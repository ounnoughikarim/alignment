import CommonBotFunctions from "/vocables/modules/bots/_commonBotFunctions.js";
import { matchesCaseAndPlural } from "./matchUtils.js";

var AlignmentWorkflow = (function () {
    var self = {};

    self.nodeIdSeparator = " ||| ";
    self.propertyUris = {
        "owl:equivalentClass": "http://www.w3.org/2002/07/owl#equivalentClass",
        "rdfs:subClassOf": "http://www.w3.org/2000/01/rdf-schema#subClassOf",
        "rdfs:label": "http://www.w3.org/2000/01/rdf-schema#label",
        "rdf:type": "http://www.w3.org/1999/02/22-rdf-syntax-ns#type",
        "skos:exactMatch": "http://www.w3.org/2004/02/skos/core#exactMatch",
        "skos:broader": "http://www.w3.org/2004/02/skos/core#broader",
    };
    self.owlClassUri = "http://www.w3.org/2002/07/owl#Class";
    self.validations = {
        exact: { title: "Exact matches", OWL: "owl:equivalentClass", SKOS: "skos:exactMatch" },
        aiExact: { title: "Exact match AI", OWL: "owl:equivalentClass", SKOS: "skos:exactMatch" },
        subclassOf: { title: "SubclassOf", OWL: "rdfs:subClassOf", SKOS: "skos:broader" },
        subclassOfInverse: { title: "SubclassOf inverse", OWL: "rdfs:subClassOf", SKOS: "skos:broader" },
    };

    // Number of class URIs per SPARQL query (keeps the GET URL short enough).
    var DEFINITIONS_BATCH_SIZE = 60;
    self.existingTriplesBatchSize = 60;
    // Predicate-name fragments that identify a textual definition (mirrors Sparql_common.isTripleObjectString).
    var DEFINITION_PREDICATE_HINTS = ["definition", "comment", "description"];

    /**
     * Rewrites the title line of the result section holding divId as "<base label> (<count>)".
     * The base wording lives in the data-label attribute of the .Alignment_resultTitle element, so
     * repeated renders never stack counts. Every result table displays its total through this one call.
     * @param {string} divId - The result box div id (the title is looked up from its section).
     * @param {number} count - Number of rows displayed in that table.
     * @returns {void}
     */
    self.setResultCount = function (divId, count) {
        var section = $("#" + divId).closest(".Alignment_resultSection");
        var titleElement = section.find(".Alignment_resultTitle");
        if (titleElement.length === 0) {
            return;
        }
        var baseLabel = titleElement.attr("data-label");
        if (!baseLabel) {
            baseLabel = titleElement.text();
            titleElement.attr("data-label", baseLabel);
        }
        titleElement.text(baseLabel + " (" + count + ")");
    };

    /**
     * Splits AlignmentMakeSimilars candidate pairs into exact vs non-exact matches.
     * @param {Object} bulkSimilars - { srcLabel: { tgtUri: { label, score } } }
     * @param {Object} fromWordsMap - { srcLabel: [srcUri] }
     * @returns {{exact: Array, nonExact: Array}} Pairs { srcUri, srcLabel, tgtUri, tgtLabel, score }.
     */
    self.splitExactMatches = function (bulkSimilars, fromWordsMap) {
        var exact = [];
        var nonExact = [];
        Object.keys(bulkSimilars).forEach(function (srcLabel) {
            var targets = bulkSimilars[srcLabel];
            fromWordsMap[srcLabel].forEach(function (srcUri) {
                Object.keys(targets).forEach(function (tgtUri) {
                    var pair = {
                        srcUri: srcUri,
                        srcLabel: srcLabel,
                        tgtUri: tgtUri,
                        tgtLabel: targets[tgtUri].label,
                        score: targets[tgtUri].score,
                    };
                    if (matchesCaseAndPlural(srcLabel, pair.tgtLabel)) {
                        exact.push(pair);
                    } else {
                        nonExact.push(pair);
                    }
                });
            });
        });
        return { exact: exact, nonExact: nonExact };
    };

    /**
     * Builds the SPARQL SELECT returning a textual definition for a batch of class URIs of one source.
     * Keeps any predicate whose name contains "definition", "comment" or "description".
     * @param {string} source - The source name (key of Config.sources).
     * @param {Array} uris - Class URIs for this batch.
     * @returns {string} The SPARQL query.
     */
    function buildDefinitionsQuery(source, uris) {
        var fromStr = window.Sparql_common.getFromStr(source);
        var values = uris
            .map(function (u) {
                return "<" + u + ">";
            })
            .join(" ");
        var predFilters = DEFINITION_PREDICATE_HINTS.map(function (hint) {
            return "CONTAINS(LCASE(STR(?p)), \"" + hint + "\")";
        }).join(" || ");
        var query = "PREFIX rdfs: <http://www.w3.org/2000/01/rdf-schema#> ";
        query += "SELECT DISTINCT ?class ?def " + fromStr + " WHERE { ";
        query += "VALUES ?class { " + values + " } ";
        query += "?class ?p ?def . ";
        query += "FILTER(isLiteral(?def)) ";
        query += "FILTER(" + predFilters + ") ";
        query += "} LIMIT 10000";
        return query;
    }

    /**
     * Fetches the first textual definition found for each class URI of a single source, in batches.
     * @param {string} source - The source name.
     * @param {Array} classUris - The class URIs to look up.
     * @param {function} callback - callback(err, { uri: definitionText }).
     * @returns {void}
     */
    self.fetchDefinitions = function (source, classUris, callback) {
        var definitionsByUri = {};
        if (!classUris || classUris.length === 0) {
            return callback(null, definitionsByUri);
        }
        var serverUrl = window.Config.sources[source].sparql_server.url;
        var url = serverUrl + "?format=json&query=";
        if (window.Config.sources[source].sparql_server.no_params) {
            url = serverUrl;
        }
        var index = 0;
        function nextBatch() {
            if (index >= classUris.length) {
                return callback(null, definitionsByUri);
            }
            var batch = classUris.slice(index, index + DEFINITIONS_BATCH_SIZE);
            index += DEFINITIONS_BATCH_SIZE;
            var query = buildDefinitionsQuery(source, batch);
            window.Sparql_proxy.querySPARQL_GET_proxy(url, query, "", { source: source }, function (err, result) {
                if (err) {
                    return callback(err);
                }
                result.results.bindings.forEach(function (binding) {
                    var uri = binding.class.value;
                    // Keep the first non-empty definition found per class.
                    if (!definitionsByUri[uri] && binding.def && binding.def.value) {
                        definitionsByUri[uri] = binding.def.value;
                    }
                });
                nextBatch();
            });
        }
        nextBatch();
    };

    /**
     * Builds the in-memory definitions structure for the classes involved in the non-exact pairs
     * (source + target): fetches each class definition from SousLeSens and returns it.
     * This data feeds the AI treatment.
     * @param {string} fromSource - Source-from name.
     * @param {string} targetSource - Target source name.
     * @param {Array} pairs - Non-exact pairs ({ srcUri, srcLabel, tgtUri, tgtLabel }).
     * @param {function} callback - callback(err, definitions).
     * @returns {void}
     */
    self.buildDefinitions = function (fromSource, targetSource, pairs, callback) {
        var fromLabelByUri = {};
        var targetLabelByUri = {};
        (pairs || []).forEach(function (pair) {
            if (pair.srcUri) {
                fromLabelByUri[pair.srcUri] = pair.srcLabel;
            }
            if (pair.tgtUri) {
                targetLabelByUri[pair.tgtUri] = pair.tgtLabel;
            }
        });
        var fromUris = Object.keys(fromLabelByUri);
        var targetUris = Object.keys(targetLabelByUri);

        self.fetchDefinitions(fromSource, fromUris, function (errFrom, fromDefs) {
            if (errFrom) {
                return callback(errFrom);
            }
            self.fetchDefinitions(targetSource, targetUris, function (errTarget, targetDefs) {
                if (errTarget) {
                    return callback(errTarget);
                }
                var definitions = { from: [], target: [] };
                fromUris.forEach(function (uri) {
                    var def = fromDefs[uri];
                    if (!def) {
                        def = "";
                    }
                    definitions.from.push({ uri: uri, label: fromLabelByUri[uri], definition: def });
                });
                targetUris.forEach(function (uri) {
                    var def = targetDefs[uri];
                    if (!def) {
                        def = "";
                    }
                    definitions.target.push({ uri: uri, label: targetLabelByUri[uri], definition: def });
                });
                callback(null, definitions);
            });
        });
    };

    /**
     * Classifies the non exact pairs with the AI route, using the model configured in mainConfig.llm.
     * @param {Array} nonExactPairs - Non exact pairs.
     * @param {Object} definitions - { from: [...], target: [...] }.
     * @param {function} callback - callback(err, response), response.classifications holding labels only.
     * @returns {void}
     */
    self.runAiTreatment = function (nonExactPairs, definitions, callback) {
        $.ajax({
            url: window.Config.apiUrl + "/alignment",
            type: "POST",
            contentType: "application/json",
            data: JSON.stringify({ nonExacts: nonExactPairs, definitions: definitions }),
            dataType: "json",
            success: function (response) {
                callback(null, response);
            },
            error: function (request) {
                var message = "AI treatment failed";
                if (request && request.responseJSON && request.responseJSON.error) {
                    message = request.responseJSON.error;
                }
                callback(message);
            },
        });
    };

    /**
     * Enriches LLM classifications (label-only) with the srcUri/tgtUri recovered from the original
     * non-exact pairs, matched on (srcLabel, tgtLabel).
     * @param {Array} classifications - [{ srcLabel, tgtLabel, category, reason }].
     * @param {Array} pairs - Non-exact pairs with { srcUri, srcLabel, tgtUri, tgtLabel }.
     * @returns {Array} Enriched items [{ srcUri, srcLabel, tgtUri, tgtLabel, category, reason }].
     */
    self.enrichWithUris = function (classifications, pairs) {
        var pairsByLabels = {};
        pairs.forEach(function (pair) {
            var labelsKey = pair.srcLabel + self.nodeIdSeparator + pair.tgtLabel;
            if (!pairsByLabels[labelsKey]) {
                pairsByLabels[labelsKey] = [];
            }
            pairsByLabels[labelsKey].push(pair);
        });
        var enriched = [];
        classifications.forEach(function (classification) {
            var labelsKey = classification.srcLabel + self.nodeIdSeparator + classification.tgtLabel;
            var srcUri = null;
            var tgtUri = null;
            // two classes can share a label: each answer takes the next pair
            var pair = (pairsByLabels[labelsKey] || []).shift();
            if (pair) {
                srcUri = pair.srcUri;
                tgtUri = pair.tgtUri;
            }
            enriched.push({
                srcUri: srcUri,
                srcLabel: classification.srcLabel,
                tgtUri: tgtUri,
                tgtLabel: classification.tgtLabel,
                category: classification.category,
                reason: classification.reason,
            });
        });
        return enriched;
    };

    /**
     * Splits enriched classifications into per-category buckets.
     * @param {Array} enriched - Enriched items with a `category`.
     * @returns {Object} { exactAi, subclassOf, subclassOfInverse, notMatch, unknown, other }.
     */
    self.splitByAiCategory = function (enriched) {
        var buckets = { exactAi: [], subclassOf: [], subclassOfInverse: [], notMatch: [], unknown: [], other: [] };
        (enriched || []).forEach(function (item) {
            var category = String(item.category || "").trim().toLowerCase();
            if (category === "exact match ai") {
                buckets.exactAi.push(item);
            } else if (category === "subclassof") {
                buckets.subclassOf.push(item);
            } else if (category === "subclassof inverse") {
                buckets.subclassOfInverse.push(item);
            } else if (category === "not match") {
                buckets.notMatch.push(item);
            } else if (category === "unknown") {
                buckets.unknown.push(item);
            } else {
                buckets.other.push(item);
            }
        });
        return buckets;
    };

    self.getProperty = function (validationName, alignment) {
        return self.validations[validationName][alignment.alignmentType];
    };

    self.isThirdSource = function (alignment) {
        return alignment.writeSource !== alignment.fromSource && alignment.writeSource !== alignment.toSource;
    };

    // the class of the source written into is the subject, the From class in a third source
    self.isToClassSubject = function (validationName, alignment) {
        if (validationName === "subclassOf") {
            return false;
        }
        if (validationName === "subclassOfInverse") {
            return true;
        }
        return alignment.writeSource === alignment.toSource;
    };

    /**
     * Triples of the given pairs: their link, plus the label and the type of both classes in a third
     * source, which knows neither of them. Read by the write and by the export alike.
     * @param {Array} pairs - Pairs { srcUri, srcLabel, tgtUri, tgtLabel }.
     * @param {string} validationName - Key of self.validations.
     * @param {Object} alignment - { fromSource, toSource, alignmentType, writeSource }.
     * @returns {Array} Triples { subject, predicate, object, isString }, literals already escaped.
     */
    self.getTriples = function (pairs, validationName, alignment) {
        var propertyUri = self.propertyUris[self.getProperty(validationName, alignment)];
        var isToClassSubject = self.isToClassSubject(validationName, alignment);
        var triples = [];
        var labelByClassUri = {};
        pairs.forEach(function (pair) {
            labelByClassUri[pair.srcUri] = pair.srcLabel;
            labelByClassUri[pair.tgtUri] = pair.tgtLabel;
            if (isToClassSubject) {
                triples.push({ subject: pair.tgtUri, predicate: propertyUri, object: pair.srcUri });
            } else {
                triples.push({ subject: pair.srcUri, predicate: propertyUri, object: pair.tgtUri });
            }
        });
        if (!self.isThirdSource(alignment)) {
            return triples;
        }
        for (var classUri in labelByClassUri) {
            var label = CommonBotFunctions.toSafeTransportText(labelByClassUri[classUri]);
            triples.push({ subject: classUri, predicate: self.propertyUris["rdfs:label"], object: label, isString: true });
            triples.push({ subject: classUri, predicate: self.propertyUris["rdf:type"], object: self.owlClassUri });
        }
        return triples;
    };

    self.toNTriples = function (triples) {
        var lines = triples.map(function (triple) {
            var object = "<" + triple.object + ">";
            if (triple.isString) {
                object = '"' + triple.object + '"';
            }
            return "<" + triple.subject + "> <" + triple.predicate + "> " + object + " .";
        });
        return lines.join("\n");
    };

    // a class keeps the label it already has in the source, whatever its text
    self.getTripleKey = function (triple) {
        if (triple.predicate === self.propertyUris["rdfs:label"]) {
            return triple.subject + self.nodeIdSeparator + triple.predicate;
        }
        return triple.subject + self.nodeIdSeparator + triple.predicate + self.nodeIdSeparator + triple.object;
    };

    self.fetchExistingTripleKeys = function (triples, source, callback) {
        var subjects = {};
        var predicates = {};
        triples.forEach(function (triple) {
            subjects["<" + triple.subject + ">"] = 1;
            predicates["<" + triple.predicate + ">"] = 1;
        });
        var predicatesStr = Object.keys(predicates).join(",");
        var subjectBatches = common.array.slice(Object.keys(subjects), self.existingTriplesBatchSize);
        var existingTripleKeys = {};
        var url = Config.sources[source].sparql_server.url + "?format=json&query=";
        async.eachSeries(
            subjectBatches,
            function (subjectBatch, callbackEach) {
                var query = "SELECT DISTINCT ?subject ?predicate ?object " + Sparql_common.getFromStr(source, false, true);
                query += " WHERE { VALUES ?subject { " + subjectBatch.join(" ") + " } ?subject ?predicate ?object FILTER (?predicate IN (" + predicatesStr + ")) }";
                Sparql_proxy.querySPARQL_GET_proxy(url, query, "", { source: source }, function (err, result) {
                    if (err) {
                        return callbackEach(err);
                    }
                    result.results.bindings.forEach(function (binding) {
                        var tripleKey = self.getTripleKey({ subject: binding.subject.value, predicate: binding.predicate.value, object: binding.object.value });
                        existingTripleKeys[tripleKey] = 1;
                    });
                    callbackEach();
                });
            },
            function (err) {
                callback(err, existingTripleKeys);
            },
        );
    };

    /**
     * Inserts into the source the triples it does not hold yet.
     * @param {Array} triples - Triples of self.getTriples.
     * @param {string} source - The source written into.
     * @param {function} callback - callback(err, createdTriples).
     * @returns {void}
     */
    self.writeTriples = function (triples, source, callback) {
        self.fetchExistingTripleKeys(triples, source, function (err, existingTripleKeys) {
            if (err) {
                return callback(err);
            }
            var newTriples = triples.filter(function (triple) {
                return !existingTripleKeys[self.getTripleKey(triple)];
            });
            if (newTriples.length === 0) {
                return callback(null, newTriples);
            }
            Sparql_generic.insertTriples(source, newTriples, {}, function (err) {
                callback(err, newTriples);
            });
        });
    };

    self.getCreatedTriplesMessage = function (createdTriples) {
        var countByProperty = {};
        createdTriples.forEach(function (triple) {
            countByProperty[triple.predicate] = (countByProperty[triple.predicate] || 0) + 1;
        });
        var counts = [];
        for (var property in self.propertyUris) {
            var count = countByProperty[self.propertyUris[property]];
            if (count) {
                counts.push(count + " " + property);
            }
        }
        return counts.join(", ");
    };

    // the search index and the model of a source hold its classes and their parents, not its other links
    self.isReindexNeeded = function (validationName, alignment) {
        return self.isThirdSource(alignment) || self.getProperty(validationName, alignment) === "rdfs:subClassOf";
    };

    return self;
})();

export default AlignmentWorkflow;
window.AlignmentWorkflow = AlignmentWorkflow;
