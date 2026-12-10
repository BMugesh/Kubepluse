package com.kubepulse.chaos.config;

import io.fabric8.kubernetes.client.Config;
import io.fabric8.kubernetes.client.ConfigBuilder;
import io.fabric8.kubernetes.client.KubernetesClient;
import io.fabric8.kubernetes.client.KubernetesClientBuilder;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.autoconfigure.condition.ConditionalOnMissingBean;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

/**
 * Configures the Fabric8 {@link KubernetesClient} for both local kubeconfig
 * development (Minikube) and in-cluster ServiceAccount authentication.
 */
@Configuration
public class KubernetesConfig {

    private static final Logger log = LoggerFactory.getLogger(KubernetesConfig.class);
    private static final int CONNECTION_TIMEOUT_MS = 10_000;
    private static final int REQUEST_TIMEOUT_MS = 15_000;

    @Bean(destroyMethod = "close")
    @ConditionalOnMissingBean(KubernetesClient.class)
    public KubernetesClient kubernetesClient() {
        Config baseConfig = Config.autoConfigure(null);
        Config config = new ConfigBuilder(baseConfig)
                .addToNoProxy("127.0.0.1", "localhost", "::1", "kubernetes.default.svc", ".svc", ".cluster.local")
                .withConnectionTimeout(CONNECTION_TIMEOUT_MS)
                .withRequestTimeout(REQUEST_TIMEOUT_MS)
                .build();

        String mode = isRunningInCluster(config) ? "in-cluster ServiceAccount" : "local kubeconfig";
        log.info("Initializing Fabric8 KubernetesClient using {} configuration (namespace={})",
                mode, config.getNamespace());

        return new KubernetesClientBuilder()
                .withConfig(config)
                .build();
    }

    private static boolean isRunningInCluster(Config config) {
        return System.getenv("KUBERNETES_SERVICE_HOST") != null
                && config.getOauthToken() != null
                && config.getCaCertFile() != null;
    }
}
