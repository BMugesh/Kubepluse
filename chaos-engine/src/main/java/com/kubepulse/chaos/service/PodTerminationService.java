package com.kubepulse.chaos.service;

import com.kubepulse.chaos.config.ChaosProperties;
import com.kubepulse.chaos.config.TargetProperties;
import com.kubepulse.chaos.exception.ChaosException;
import com.kubepulse.chaos.model.ChaosExperiment;
import com.kubepulse.chaos.model.ExperimentStatus;
import io.fabric8.kubernetes.api.model.Pod;
import io.fabric8.kubernetes.api.model.StatusDetails;
import io.fabric8.kubernetes.client.KubernetesClient;
import io.fabric8.kubernetes.client.KubernetesClientException;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;

import java.time.Instant;
import java.util.List;

/**
 * Executes controlled, graceful pod deletion through the Fabric8 Kubernetes Client
 * after strict pre-deletion revalidation.
 */
@Service
public class PodTerminationService {

    private static final Logger log = LoggerFactory.getLogger(PodTerminationService.class);

    private final KubernetesClient kubernetesClient;
    private final SafetyPolicyService safetyPolicyService;
    private final TargetProperties targetProperties;
    private final ChaosProperties chaosProperties;

    public PodTerminationService(
            KubernetesClient kubernetesClient,
            SafetyPolicyService safetyPolicyService,
            TargetProperties targetProperties,
            ChaosProperties chaosProperties
    ) {
        this.kubernetesClient = kubernetesClient;
        this.safetyPolicyService = safetyPolicyService;
        this.targetProperties = targetProperties;
        this.chaosProperties = chaosProperties;
    }

    /**
     * Revalidates the target pod and submits a graceful Kubernetes delete request.
     */
    public Instant terminatePod(String podName, ChaosExperiment experiment) {
        Pod validatedPod = safetyPolicyService.validatePodBeforeTermination(podName, experiment);
        String namespace = validatedPod.getMetadata().getNamespace();

        Instant attemptTime = Instant.now();
        long startNanos = System.nanoTime();
        experiment.transitionTo(
                ExperimentStatus.TERMINATING,
                attemptTime,
                "Controlled pod termination initiated for " + podName
        );

        try {
            List<StatusDetails> details = kubernetesClient.pods()
                    .inNamespace(namespace)
                    .withName(podName)
                    .withGracePeriod(chaosProperties.terminationGracePeriodSeconds())
                    .delete();

            if (details == null || details.isEmpty()) {
                throw new ChaosException(
                        HttpStatus.CONFLICT,
                        experiment.getExperimentId(),
                        "Kubernetes did not confirm deletion for pod '" + podName + "'"
                );
            }

            experiment.markDeletionInitiated(attemptTime, startNanos);
            log.info("Deleted pod={} in namespace={} [experimentId={}, gracePeriodSeconds={}]",
                    podName, namespace, experiment.getExperimentId(), chaosProperties.terminationGracePeriodSeconds());
            return attemptTime;
        } catch (KubernetesClientException ex) {
            log.error("Kubernetes API failed while deleting pod={} in namespace={} [experimentId={}]",
                    podName, namespace, experiment.getExperimentId(), ex);
            throw new ChaosException(
                    HttpStatus.SERVICE_UNAVAILABLE,
                    experiment.getExperimentId(),
                    "Kubernetes API error while deleting pod '" + podName + "'",
                    ex
            );
        }
    }
}
